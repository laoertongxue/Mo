import { content } from '../app/dom'
import { mutateBlock } from './tables'
import { imageWidths } from '../markup-edit'
import { imageWidthChange } from './markdown-compatibility'
import { trackWidthDrag } from './width-drag'
import { tid } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
import type { SavedImage } from '../app/types'
import { configState } from '../settings/preferences'
import { editImage, changeImagePath, imageKey } from './image-tools'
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

export function selectImage(img: HTMLImageElement): void {
  if (selectedImg && !selectedImg.isConnected) clearImageSelection()
  content.querySelectorAll('img.md-selected').forEach((n) => n.classList.remove('md-selected'))
  selectedImg = img
  img.classList.add('md-selected')
  let handle = document.getElementById('img-handle')
  if (!handle) {
    handle = document.createElement('div')
    handle.id = 'img-handle'
    content.appendChild(handle)
    handle.addEventListener('pointerdown', (e) => {
      if (!selectedImg || readOnly) return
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
  const ir = img.getBoundingClientRect()
  const cr = content.getBoundingClientRect()
  handle.style.left = `${ir.right - cr.left + content.scrollLeft - 6}px`
  handle.style.top = `${ir.bottom - cr.top + content.scrollTop - 6}px`
}

export function imageOccurrence(img: HTMLImageElement, url: string): number {
  const images = img.closest('.blk')?.querySelectorAll('img') ?? []
  const key = imageKey(url)
  return [...images].filter(el => imageKey(el.dataset.rel || el.getAttribute('src') || '') === key).indexOf(img)
}

export async function copyImagePath(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    renderStats('已复制图片路径')
  } catch {
    reportFailure('复制图片路径失败', { label: '重试', run: () => void copyImagePath(url) })
  }
}

export function replaceImageFile(index: number, url: string, occurrence = 0): void {
  if (readOnly || !url || occurrence < 0) return
  const tab = tid()
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    if (readOnly || tab !== tid()) return
    void (async () => {
      try {
        const buf = new Uint8Array(await file.arrayBuffer())
        if (readOnly || tab !== tid()) return
        const ext = (file.name.split('.').pop() || 'png').toLowerCase()
        const saved = await invoke<SavedImage>('save_image', {
          tab,
          bytes: buf,
          ext,
          folder: configState.settings.image_folder || '',
        })
        if (readOnly || tab !== tid()) return
        await mutateBlock(index, (src) => editImage(src, url, occurrence, (token) => changeImagePath(token, saved.rel_path)), undefined, tab)
      } catch (e) {
        reportFailure(`图片替换失败：${String(e).replace(/^Error:\s*/, '')}`, {
          label: '重新选择',
          run: () => { if (tab === tid()) replaceImageFile(index, url, occurrence) },
        })
      }
    })()
  }
  input.click()
}

export function markImageFail(img: HTMLImageElement): void {
  const note = document.createElement('span')
  note.className = 'img-fail'
  note.textContent = '图片打不开'
  img.replaceWith(note)
}

export function applyImageWidths(el: HTMLElement, src: string): void {
  if (!imageWidths(src).length) return
  const images = [...el.querySelectorAll<HTMLImageElement>('img')]
  const paths = images.map((img) => img.dataset.rel || img.getAttribute('src') || '')
  const seen = new Map<string, number>()
  images.forEach((img, i) => {
    const rel = imageKey(paths[i]!)
    if (!rel) return
    const occurrence = seen.get(rel) ?? 0
    seen.set(rel, occurrence + 1)
    editImage(src, paths[i]!, occurrence, (token) => {
      const width = imageWidths(token)[0]?.width
      if (width) img.style.width = `${width}px`
      const suffix = img.nextSibling
      if (width && token.startsWith('!') && suffix instanceof Text) {
        suffix.data = suffix.data.replace(/^\{width=\d+\}/, '')
      }
      return token
    })
  })
}
