import { content } from '../app/dom'
import { mutateBlock } from './tables'
import { srcRange } from '../caret'
import { imageWidthChange } from './markdown-compatibility'
import { trackWidthDrag } from './width-drag'
import { cur, tid } from '../documents/session'
import { editorState, editTail } from './session'
import { invoke } from '@tauri-apps/api/core'
import type { SavedImage } from '../app/types'
import { configState } from '../settings/preferences'
import { editImage, changeImagePath, imageKey, referenceImage, type ImageOccurrence } from './image-tools'
import { standaloneImage, type ImageLayout } from './image-layout'
import { readOnly } from './modes'
import { renderStats, reportFailure } from '../app/status'

export let selectedImg: HTMLImageElement | null = null

/** 清掉图片选中态与浮动手柄（切标签、块重挂/改内容后调用）。 */
export function clearImageSelection(): void {
  selectedImg?.classList.remove('md-selected')
  selectedImg = null
  content.querySelectorAll('img.md-selected').forEach((n) => n.classList.remove('md-selected'))
  document.getElementById('img-handle')?.remove()
}

export function selectImage(img: HTMLImageElement, resize?: ((e: PointerEvent) => void) | null): void {
  if (selectedImg && !selectedImg.isConnected) clearImageSelection()
  content.querySelectorAll('img.md-selected').forEach((n) => n.classList.remove('md-selected'))
  selectedImg = img
  img.classList.add('md-selected')
  if (resize === null) return
  let handle = document.getElementById('img-handle')
  if (!handle) {
    handle = document.createElement('div')
    handle.id = 'img-handle'
    handle.title = '左右拖动调整图片宽度'
    content.appendChild(handle)
    handle.addEventListener('pointerdown', (e) => {
      if (!selectedImg || readOnly) return
      if (resize) return resize(e)
      const target = selectedImg
      const tab = tid()
      trackWidthDrag(e, target, 32, 1600, w => {
        if (readOnly || tab !== tid() || selectedImg !== target) return
        const host = target.closest('.blk') as HTMLElement | null
        const index = Number(host?.dataset.index)
        const url = target.dataset.rel || target.getAttribute('src') || ''
        if (!Number.isFinite(index) || !url) return
        const occurrence = imageOccurrence(target, url)
        void mutateBlock(index, src => imageWidthChange(src, url, occurrence, w), undefined, tab, target)
      })
    })
  }
  positionImageHandle(img, handle)
}

export function positionImageHandle(img: HTMLImageElement, handle = document.getElementById('img-handle')) {
  if (!handle || selectedImg !== img) return
  const ir = img.getBoundingClientRect()
  const cr = content.getBoundingClientRect()
  const edge = img.dataset.imageAlign === 'right' ? ir.left : ir.right
  handle.title = '拖动调整宽度 · 当前 ' + Math.round(ir.width) + ' 像素'
  handle.style.left = `${edge - cr.left + content.scrollLeft - 6}px`
  handle.style.top = `${ir.bottom - cr.top + content.scrollTop - 6}px`
}

const references = new WeakMap<HTMLElement, Exclude<ImageOccurrence, number>>()

export function imageOccurrence(img: HTMLElement, url: string): ImageOccurrence {
  const ref = references.get(img)
  if (ref) return ref
  const images = img.closest('.blk')?.querySelectorAll<HTMLElement>('img,.img-fail[data-rel]') ?? []
  const key = imageKey(url)
  return [...images].filter(el => !references.has(el) && imageKey(el.dataset.rel || el.getAttribute('src') || '') === key).indexOf(img)
}

export async function copyImagePath(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    renderStats('已复制图片路径')
  } catch {
    reportFailure('复制图片路径失败', { label: '重试', run: () => void copyImagePath(url) })
  }
}

export function replaceImageFile(index: number, url: string, occurrence: ImageOccurrence = 0): void {
  if (readOnly || !url || (typeof occurrence === 'number' && occurrence < 0)) return
  const tab = tid()
  const owner = cur()
  if (!owner) return
  const { rev, path } = owner
  const visit = editorState.historyVisit
  const current = () => {
    if (readOnly || cur() !== owner || visit !== editorState.historyVisit) return false
    if (rev === owner.rev && path === owner.path && !editTail.has(tab)) return true
    renderStats('文稿已变化，请重新选择要替换的图片')
    return false
  }
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    if (!current()) return
    void (async () => {
      try {
        const buf = new Uint8Array(await file.arrayBuffer())
        if (!current()) return
        const ext = (file.name.split('.').pop() || 'png').toLowerCase()
        const saved = await invoke<SavedImage>('save_image', {
          tab,
          bytes: buf,
          ext,
          folder: configState.settings.image_folder || '',
        })
        if (!current()) return
        await mutateBlock(index, (src) => editImage(src, url, occurrence, (token) => changeImagePath(token, saved.rel_path)), undefined, tab)
      } catch (e) {
        reportFailure(`图片替换失败：${String(e).replace(/^Error:\s*/, '')}`, {
          label: '重新选择',
          run: () => { if (current()) replaceImageFile(index, url, occurrence) },
        })
      }
    })()
  }
  input.click()
}

export function markImageFail(img: HTMLImageElement, reason = '文件无法解码或加载失败'): void {
  const note = document.createElement('span')
  note.className = 'img-fail'
  const src = img.dataset.rel || img.getAttribute('src') || ''
  const local = !!src && !/^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(src)
  let name = img.alt
  if (local) {
    try { name = decodeURIComponent(src) } catch { name = src }
    note.dataset.rel = src
    const ref = references.get(img)
    if (ref) references.set(note, ref)
  }
  note.title = [name, reason].filter(Boolean).join('\n')
  note.textContent = '图片打不开'
  if (name) note.textContent += ' · ' + name.slice(0, 90)
  if (!img.closest('.md-export-stage') && img.closest('.blk')) {
    const tab = tid()
    function action(label: string, run: (index: number) => void) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.onpointerdown = button.onmousedown = e => e.stopPropagation()
      button.onclick = e => {
        e.stopPropagation()
        e.preventDefault()
        const index = Number(note.closest<HTMLElement>('.blk')?.dataset.index)
        if (note.isConnected && tab === tid() && Number.isInteger(index)) run(index)
      }
      note.append(button)
    }
    if (local && !readOnly) action('重新选择图片', index => replaceImageFile(index, src, imageOccurrence(note, src)))
    action('检查本篇', () => {
      void import('../export/document').then(({ openExport }) => {
        if (note.isConnected && tab === tid()) return openExport()
      })
    })
  }
  img.replaceWith(note)
}

export const imageLayouts = new WeakMap<HTMLImageElement, ImageLayout>()

export function applyImageWidths(el: HTMLElement, src: string): void {
  const images = el.querySelectorAll('img')
  if (!images.length) return
  const layout = images.length === 1 ? standaloneImage(src) : null
  for (const img of images) {
    if (layout) {
      imageLayouts.set(img, layout)
      img.dataset.imageAlign = layout.align
      img.title ||= '拖动移动图片，单击调整大小和对齐方式'
    } else {
      imageLayouts.delete(img)
      delete img.dataset.imageAlign
    }
    if (!img.closest('a')) img.draggable = false
  }
  // Rust 已把 {width=N} 写进对应图片的样式，HTML 自带 width。
  // 再按 URL 的出现次数套用会把下一张图的宽度写到引用图上。
  for (const img of el.querySelectorAll<HTMLImageElement>('img[data-src]')) {
    const range = srcRange(img)
    if (!range) continue
    const suffix = /^[ \t]*\{width=(\d+)\}/.exec(src.slice(range.e))
    const token = src.slice(range.s, range.e) + (suffix?.[0] ?? '')
    if (referenceImage(token)) references.set(img, { start: range.s, token })
    if (suffix) img.style.width = suffix[1] + 'px'
  }
}
