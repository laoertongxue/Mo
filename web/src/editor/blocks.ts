import { blockMeta } from './block-source'
import { readOnly } from './modes'
import { tid, docState, tabs } from '../documents/session'
import { editorState, enqueueTabEdit } from './session'
import { invoke } from '@tauri-apps/api/core'
import { planBlockMove } from '../block-move'
import type { EditOut, OutlineItem } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'
import { jumpTo } from './search'

export async function moveBlock(from: number, to: number): Promise<void> {
  if (readOnly || from === to) return
  const tab = tid()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    // 一次 edit 完成重排：undo 一步恢复原样，不会重复/丢块；块起点以 queue 执行时为准。
    const n = tab === docState.curId ? editorState.v.metaCount() : (tabs.find((x) => x.id === tab)?.blocks.length ?? 0)
    if (from < 0 || to < 0 || from >= n || to >= n) return
    const text = await invoke<string>('get_document_text', { tab })
    const starts = Array.from({ length: n }, (_, i) => blockMeta(tab, i)?.u16_start ?? 0)
    const plan = planBlockMove(text, starts, from, to)
    if (!plan || plan.text === text.slice(plan.start, plan.end)) return
    const out = await invoke<EditOut>('edit', { tab, start: plan.start, end: plan.end, text: plan.text })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId && to < editorState.v.metaCount()) await jumpTo(to, editorState.v.metaAt(to)!.u16_start)
  })
  await editorState.lastEdit
}

export function wireLinkHints(el: HTMLElement): void {
  el.querySelectorAll<HTMLAnchorElement>('a[href], a.md-wikilink').forEach((a) => {
    if (a.closest('sup.footnote-ref')) return
    a.title = '单击打开，⌥ 单击编辑'
  })
}

export function wireBlockGrip(el: HTMLElement, index: number): void {
  if (el.querySelector('.blk-grip')) return
  const grip = document.createElement('button')
  grip.type = 'button'
  grip.className = 'blk-grip'
  grip.draggable = true
  grip.title = '拖动调整这段的顺序'
  grip.setAttribute('aria-label', '拖动调整这段的顺序')
  grip.tabIndex = -1
  grip.textContent = '⋮⋮'
  grip.addEventListener('dragstart', (e) => {
    // spliceBlocks 只平移 .blk 的 data-index，不重绑闭包：拖拽时现读，避免搬错块。
    const live = (el.closest('.blk') as HTMLElement | null)?.dataset.index ?? String(index)
    e.dataTransfer?.setData('application/x-mo-block', live)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  })
  el.appendChild(grip)
}

export async function fillLiveToc(el: HTMLElement, src: string): Promise<void> {
  if (src.trim() !== '[[toc]]') return
  const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
  const box = document.createElement('nav')
  box.className = 'toc-live'
  const title = document.createElement('strong')
  title.textContent = '目录'
  box.appendChild(title)
  if (!items.length) {
    const empty = document.createElement('p')
    empty.textContent = '这篇还没有标题。'
    box.appendChild(empty)
  }
  for (const o of items) {
    if (o.text.trim() === '目录') continue
    const a = document.createElement('button')
    a.type = 'button'
    a.className = 'toc-jump'
    a.style.paddingLeft = `${(o.level - 1) * 12}px`
    a.textContent = o.text
    a.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      void jumpTo(o.block, o.u16_start, true)
    }
    box.appendChild(a)
  }
  // 等大纲返回期间块可能已卸载/换标签：别用旧目录盖掉新内容。
  if (!el.isConnected) return
  el.replaceChildren(box)
  const live = Number((el.closest('.blk') as HTMLElement | null)?.dataset.index ?? el.dataset.index)
  if (Number.isFinite(live)) editorState.v?.remeasure(live)
}

export function wireDocAnchors(el: HTMLElement): void {
  el.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((a) => {
    if (a.dataset.tocWired) return
    a.dataset.tocWired = '1'
    a.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      if (a.closest('sup.footnote-ref')) return
      e.preventDefault()
      const label = (a.textContent || '').trim()
      let href = (a.getAttribute('href') || '').slice(1)
      try {
        href = decodeURIComponent(href)
      } catch {
        /* 转义坏了（如 `#100%`）就按原文查 */
      }
      void (async () => {
        const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
        const hit = items.find((o) => o.text.trim() === label || o.text.trim() === href)
        if (hit) await jumpTo(hit.block, hit.u16_start, true)
      })()
    })
  })
}
