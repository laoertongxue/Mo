import { content } from '../app/dom'
import { mutateBlock } from './tables'
import { withImageWidth, imageWidths } from '../markup-edit'
import { tid } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
import type { SavedImage } from '../app/types'
import { configState } from '../settings/preferences'
import { reportFailure } from '../app/status'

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
      if (!selectedImg) return
      e.preventDefault()
      e.stopPropagation()
      const target = selectedImg
      const startX = e.clientX
      const startW = target.getBoundingClientRect().width
      const move = (ev: PointerEvent) => {
        target.style.width = `${Math.max(32, Math.round(startW + ev.clientX - startX))}px`
      }
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        const w = Math.max(32, Math.round(startW + ev.clientX - startX))
        target.style.width = ''
        if (Math.abs(w - startW) < 4) return
        const host = target.closest('.blk') as HTMLElement | null
        const index = Number(host?.dataset.index)
        const url = target.dataset.rel || ''
        if (!Number.isFinite(index) || !url) return
        void mutateBlock(index, (src) => withImageWidth(src, url, w))
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    })
  }
  const ir = img.getBoundingClientRect()
  const cr = content.getBoundingClientRect()
  handle.style.left = `${ir.right - cr.left + content.scrollLeft - 6}px`
  handle.style.top = `${ir.bottom - cr.top + content.scrollTop - 6}px`
}

export function replaceImageFile(index: number, url: string): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    const tab = tid()
    void (async () => {
      try {
        const buf = new Uint8Array(await file.arrayBuffer())
        const ext = (file.name.split('.').pop() || 'png').toLowerCase()
        const saved = await invoke<SavedImage>('save_image', {
          tab,
          bytes: buf,
          ext,
          folder: configState.settings.image_folder || '',
        })
        await mutateBlock(index, (src) => (url ? src.split(url).join(saved.rel_path) : src), undefined, tab)
      } catch (e) {
        reportFailure(`图片替换失败：${String(e).replace(/^Error:\s*/, '')}`, {
          label: '重新选择',
          run: () => replaceImageFile(index, url),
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
  const widths = imageWidths(src)
  if (!widths.length) return
  el.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    const rel = img.dataset.rel || img.getAttribute('src') || ''
    const hit = widths.find((w) => rel === w.url || rel.endsWith(`/${w.url}`) || w.url.endsWith(rel))
    if (hit) img.style.width = `${hit.width}px`
  })
  const texts: Text[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) texts.push(node as Text)
  for (const t of texts) {
    if (!t.data.includes('{width=') || t.parentElement?.closest('code, pre')) continue
    t.data = t.data.replace(/\{width=\d+\}/g, '')
  }
}
