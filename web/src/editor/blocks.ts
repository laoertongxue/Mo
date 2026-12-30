import { readBlockWindow, absoluteChange } from './block-window'
import { blockMeta } from './block-source'
import { findHeading } from '../export/heading-anchors'
import { readOnly } from './modes'
import { cur, tid } from '../documents/session'
import { editorState, selection } from './session'
import { invoke } from '@tauri-apps/api/core'
import { planBlockMove } from '../block-move'
import type { EditOut, OutlineItem } from '../app/types'
import { jumpTo } from './search'
import { queueCaretEdit } from './replace-selection'
import { clearSpan } from './actions'
import { proxy } from './instance'
import { KIND } from '../virtual'
import { renderStats, reportFailure } from '../app/status'
import { objectChange, type ObjectAction } from './object-edit'
import { changeSelectionBlock, type SelectionBlock } from './selection-block'

export type BlockAction = 'move' | ObjectAction | SelectionBlock

/** 拖动、菜单和键盘都经同一笔历史记录。连续输入在移动后的光标处接续。 */
export async function moveBlock(from: number, to: number, action: BlockAction = 'move'): Promise<void> {
  const owner = cur()
  if (!owner || (from === to && action === 'move')) return
  const tab = owner.id
  const { path, rev } = owner
  const visit = editorState.historyVisit
  const valid = () => cur() === owner && owner.path === path && owner.rev === rev &&
    editorState.historyVisit === visit && editorState.viewMode !== 'source' &&
    !readOnly && !editorState.srcComposing && !proxy.ime.isComposing
  if (!valid()) return
  const caret = !editorState.wholeDoc && editorState.activeBlock === from ? editorState.caretRaw : null
  clearSpan()
  selection.dragSeq++
  proxy.ta.focus({ preventScroll: true })
  queueCaretEdit(tab, async () => {
    if (!valid()) return
    const n = editorState.v.metaCount()
    const meta = blockMeta(tab, from)
    if (!meta || meta.front_matter || to < 0 || to >= n || blockMeta(tab, to)?.front_matter) return
    const {text, first:base, origin, starts, crlf} = await readBlockWindow(
      tab, i => blockMeta(tab,i), from, action === 'move' ? to : from, true)
    if (!valid()) return
    const first = starts[from-base]
    const next = starts[from-base+1]
    let plan: { start: number; end: number; text: string; placeholder?: boolean } | null
    if (action === 'move') {
      if (crlf && !text.includes('\r\n')) {
        renderStats('段落换行格式不一致，已保留原文')
        return
      }
      plan = planBlockMove(text, starts, from-base, to-base, { kind: meta.kind, raw: caret })
    } else if (action === 'before' || action === 'after' || action === 'delete' || action === 'duplicate') {
      plan = objectChange(text, first, next, { kind: 'block' }, action)
    } else {
      const target = text.slice(first, next).replace(/(?:\r?\n[ \t]*)+$/, '')
      const change = changeSelectionBlock(target, meta.kind, 0, target.length, action)
      plan = change && { start: first + change.start, end: first + change.end, text: change.text }
    }
    if (!plan) {
      renderStats('无法确定完整段落范围，已保留原文')
      return
    }
    if (plan.text === text.slice(plan.start, plan.end)) return
    plan = absoluteChange(plan, origin)
    const out = await invoke<EditOut>('edit', { tab, ...plan, merge: false })
    if (plan.placeholder) {
      const point = plan.start + plan.text.indexOf('\u200b')
      const at = out.meta.findIndex(m => m.kind === KIND.PARAGRAPH && m.u16_start === point)
      if (at >= 0) Object.assign(out, { caret_block: out.win_from + at, caret_block_u16: point,
        caret_source: '\u200b', caret_u16: 1, replacePlaceholder: true })
    }
    return out
  })
  await editorState.lastEdit?.catch(error => reportFailure('段落操作失败 · ' + String(error)))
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
  grip.draggable = false
  grip.title = '点击打开段落菜单，拖动调整顺序'
  grip.setAttribute('aria-label', '段落操作，拖动调整顺序')
  grip.setAttribute('aria-haspopup', 'menu')
  grip.tabIndex = -1
  grip.textContent = '⋮⋮'
  // 虚拟滚动会平移 index，每次操作时再核对目标，不能使用旧索引。
  grip.onpointerdown = e => {
    const live = (el.closest('.blk') as HTMLElement | null)?.dataset.index ?? String(index)
    if (editorState.v.nodeAt(Number(live)) !== el) e.stopPropagation()
  }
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
      if (a.closest('sup.footnote-ref,.footnote-backref,.md-wikilink')) return
      e.preventDefault()
      const owner = cur()
      if (!owner) return
      const { rev } = owner
      const visit = editorState.historyVisit
      const current = () => cur() === owner && owner.rev === rev && editorState.historyVisit === visit
      let href = (a.getAttribute('href') || '').slice(1)
      try {
        href = decodeURIComponent(href)
      } catch {
        /* 转义坏了（如 `#100%`）就按原文查 */
      }
      void (async () => {
        const items = await invoke<OutlineItem[]>('outline_document', { tab: owner.id })
        if (!current() || !a.isConnected) return
        const hit = findHeading(items, href)
        if (hit) await jumpTo(hit.block, hit.u16_start, true, current)
      })().catch(() => { if (current()) renderStats('文内跳转失败，请稍后重试') })
    })
  })
}
