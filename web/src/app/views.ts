import { proxy } from '../editor/instance'
import { invoke } from '@tauri-apps/api/core'
import type { OutlineItem } from './types'
import { cur, tid } from '../documents/session'
import { mindmapView, presentView } from '../library/sidebar'
import { jumpTo } from '../editor/search'
import { renderStats } from './status'
import { slidesFromDoc } from '../present'
import { editorState } from '../editor/session'
import { srcMode } from './dom'
import { renderMath } from '../render-math'
import { renderDiagrams } from '../render-diagram'
import { finalizeExportStage } from '../render-post'
import { resolveLocalImages } from '../editor/media'
import { makeExportStage } from '../exporter'

export async function openMindmap(): Promise<void> {
  const owner = cur()
  const rev = owner?.rev
  try {
    const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
    if (!owner || cur() !== owner || owner.rev !== rev) return
    mindmapView.open(
      items.map((o) => ({ level: o.level, text: o.text, block: o.block })),
      (block) => {
        mindmapView.close()
        if (cur() === owner && owner.rev === rev) void jumpTo(block, 0)
      },
    )
  } catch (e) {
    renderStats(`导图失败：${String(e)}`)
  }
}

export async function openPresent(): Promise<void> {
  const owner = cur()
  if (!owner) return
  const tab = owner.id
  const rev = owner.rev
  const same = () => cur() === owner && owner.rev === rev
  try {
    const [text, items] = await Promise.all([
      invoke<string>('get_document_text', { tab }),
      invoke<OutlineItem[]>('outline_document', { tab }),
    ])
    if (!same()) return
    const slides = slidesFromDoc(text, items)
    const end = editorState.v.metaCount()
    slides.forEach((slide, index) => {
      const from = slide.block + 1
      const count = (slides[index + 1]?.block ?? end) - from
      if (count <= 0) return
      slide.render = async (page) => {
        if (!same()) throw Error('演示文稿已变化')
        const htmls = await invoke<string[]>('get_blocks_html', { tab, from, count })
        if (!page.isConnected) return
        if (!same()) throw Error('演示文稿已变化')
        const blocks = makeExportStage(htmls)
        // 沿用正文渲染器，演示页不接收编辑、跳转或表单操作。
        blocks.querySelectorAll('a').forEach(a => a.removeAttribute('href'))
        blocks.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach(input => {
          const state = document.createElement('span')
          state.className = 'present-task'
          state.setAttribute('role', 'img')
          state.setAttribute('aria-label', input.checked ? '已完成' : '未完成')
          state.textContent = input.checked ? '☑' : '☐'
          input.replaceWith(state)
        })
        page.replaceChildren(...blocks.children)
        await renderMath(page)
        if (!page.isConnected || !same()) return
        await renderDiagrams(page)
        if (!page.isConnected || !same()) return
        await resolveLocalImages(page)
        if (!page.isConnected || !same()) return
        // 按页内块序号取原始表格源码，让手调列宽在演示时也生效。
        const sources = htmls.map((html, i) => {
          if (!html.includes('<table')) return null
          const start = editorState.v.metaAt(from + i)?.u16_start
          const end = editorState.v.metaAt(from + i + 1)?.u16_start ?? text.length
          return start == null ? null : text.slice(start, end)
        })
        finalizeExportStage(page, { toc: items, sources })
        page.querySelectorAll('a').forEach(a => a.removeAttribute('href'))
      }
    })
    presentView.open(slides)
  } catch (e) {
    renderStats(`演示失败：${String(e)}`)
  }
}

export function closeModeViews(): void {
  const had = mindmapView.visible || presentView.visible
  if (mindmapView.visible) mindmapView.close()
  if (presentView.visible) presentView.close()
  if (had) {
    if (editorState.viewMode === 'source') srcMode.focus({ preventScroll: true })
    else proxy.ta.focus({ preventScroll: true })
  }
}
