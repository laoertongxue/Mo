import { showCard } from './actions'
import { selection, editorState, editTail } from './session'
import { blockMeta } from './block-source'
import { proxy } from './instance'
import { selectionBar } from '../writing-ui'
import { INLINE_ITEMS } from './commands'
import { hasEditorSelection, editingSource } from './focus'
import { runInline, runSelectionBlock } from './formatting'
import { canChangeBlock, selectionBlocks } from './selection-block'
import { readOnly } from './modes'
import { slashMenu, wikilinkMenu } from './completion'
import { scroller, overlay, srcMode } from '../app/dom'
import { docState } from '../documents/session'
import { normToRaw } from '../proxy'
import { sourceState } from './source'
import { KIND } from '../virtual'
import { insideInlineCode, spanOrdered } from '../editor-context'
import { applyInline } from '../inline-format'

// 只在真实选区存在时显示；点击按钮不把焦点从输入代理抢走。
export const toolsBar = selectionBar(INLINE_ITEMS, selectionBlocks, (cmd) => {
  if (toolsBar.hidden || !hasEditorSelection() || proxy.ime.isComposing || readOnly || editingSource()) return
  if (toolsBar.contains(document.activeElement)) proxy.ta.focus({ preventScroll: true })
  toolsBar.hidden = true
  if (cmd === 'card') void showCard()
  else if (typeof cmd === 'object') void runSelectionBlock(cmd.block)
  else void runInline(cmd)
}, () => refreshSelectionTools(true))
let barFrame = 0
export function refreshSelectionTools(immediate = false) {
  // 短拖选松手后，首个工具条与选区同时出现。滚动、移动仍合并到下一帧。
  if (immediate) {
    if (barFrame) cancelAnimationFrame(barFrame)
    paintSelectionTools()
  } else if (!barFrame) {
    barFrame = requestAnimationFrame(paintSelectionTools)
  }
}

function paintSelectionTools() {
  barFrame = 0
  if (
    selection.dragging ||
    editorState.wholeDoc ||
    readOnly ||
    proxy.ime.isComposing ||
    !hasEditorSelection() ||
    (document.activeElement !== proxy.ta && !toolsBar.contains(document.activeElement)) ||
    editorState.viewMode === 'source' ||
    slashMenu.open ||
    wikilinkMenu.open
  ) {
    toolsBar.hidden = true
    return
  }
  const host = scroller.getBoundingClientRect()
  let anchor: DOMRect | undefined
  let bottom = host.top
  for (const mark of overlay.querySelectorAll<HTMLElement>('.md-sel:not(.whole-sel)')) {
    const r = mark.getBoundingClientRect()
    if (r.bottom > host.top && r.top < host.bottom && r.right > host.left && r.left < host.right) {
      if (!anchor || r.top < anchor.top) anchor = r
      bottom = Math.max(bottom, r.bottom)
    }
  }
  if (!anchor) {
    toolsBar.hidden = true
    return
  }
  const ord = spanOrdered(selection.spanSel)
  const first = ord?.b0 ?? editorState.activeBlock
  const last = ord?.b1 ?? first
  const multi = first !== last
  let block = !/^\s*\$\$[\s\S]*\$\$\s*$/.test(editorState.activeRaw)
  let inline = block
  for (let i = first; i <= last && (block || inline); i++) {
    const kind = editorState.v.metaAt(i)?.kind
    block &&= canChangeBlock(kind)
    inline &&= multi ? kind === KIND.PARAGRAPH : kind !== KIND.CODE && kind !== KIND.HTML
  }
  if (toolsBar.hidden || !block) toolsBar.showBlocks(false)
  for (const btn of toolsBar.querySelectorAll<HTMLButtonElement>('button')) {
    const action = btn.dataset.action
    if (action === 'block' || selectionBlocks.some(item => item.cmd === action)) btn.disabled = !block
    else btn.disabled = action !== 'card' && (!inline || (multi && action === 'link'))
  }
  const left = Math.max(8, host.left + 4)
  const right = Math.min(window.innerWidth - 8, host.right - 4)
  toolsBar.style.maxWidth = Math.max(0, right - left) + 'px'
  toolsBar.hidden = false
  const w = toolsBar.offsetWidth, h = toolsBar.offsetHeight
  const x = anchor.left + (anchor.width - w) / 2
  const top = Math.max(8, host.top + 4), limit = Math.min(host.bottom - 4, window.innerHeight - 8) - h
  const above = anchor.top - h - 6
  const y = above >= top || (bottom + 6 > limit && top - above <= bottom + 6 - limit) ? above : bottom + 6
  toolsBar.style.left = Math.max(left, Math.min(right - w, x)) + 'px'
  toolsBar.style.top = Math.max(top, Math.min(limit, y)) + 'px'
}
new ResizeObserver(() => {
  if (!toolsBar.hidden) refreshSelectionTools()
}).observe(scroller)
scroller.addEventListener(
  'scroll',
  () => {
    if (!toolsBar.hidden || hasEditorSelection()) refreshSelectionTools()
  },
  { passive: true },
)
document.addEventListener('focusin', (e) => {
  if (e.target !== proxy.ta && !toolsBar.contains(e.target as Node)) toolsBar.hidden = true
})
document.addEventListener('mousedown', (e) => {
  if (!toolsBar.contains(e.target as Node)) toolsBar.hidden = true
})

export function smallSelection(): string | null {
  if (
    readOnly ||
    editorState.wholeDoc ||
    proxy.ime.isComposing ||
    editorState.srcComposing ||
    editTail.has(docState.curId)
  )
    return null
  if (editingSource()) {
    if (srcMode.pages?.active) {
      if (srcMode.pages.clipped) return null
      const {start, end} = srcMode.pages.selection()
      if (start === end || end - start > 4096) return null
      return srcMode.value.slice(srcMode.selectionStart, srcMode.selectionEnd)
    }
    const pos = normToRaw(sourceState.srcRaw, srcMode.selectionStart)
    let i = 0
    while (i + 1 < editorState.v.metaCount() && editorState.v.metaAt(i + 1)!.u16_start <= pos) i++
    const m = editorState.v.metaAt(i)
    if (
      !m ||
      m.kind === KIND.CODE ||
      m.kind === KIND.HTML ||
      insideInlineCode(sourceState.srcRaw.slice(m.u16_start, pos), pos)
    )
      return null
    const block = sourceState.srcRaw.slice(
      m.u16_start,
      editorState.v.metaAt(i + 1)?.u16_start ?? sourceState.srcRaw.length,
    )
    const end = normToRaw(sourceState.srcRaw, srcMode.selectionEnd)
    if (applyInline(block, pos - m.u16_start, end - m.u16_start, 'link').selectionOnly) return null
    return srcMode.value.slice(srcMode.selectionStart, srcMode.selectionEnd)
  }
  if (
    editorState.activeBlock < 0 ||
    [KIND.CODE, KIND.HTML].some((k) => k === blockMeta(docState.curId, editorState.activeBlock)?.kind)
  )
    return null
  const ord = spanOrdered(selection.spanSel)
  if (ord && ord.b0 !== ord.b1) return null
  const start = ord?.r0 ?? normToRaw(editorState.activeRaw, proxy.ta.selectionStart)
  const end = ord?.r1 ?? normToRaw(editorState.activeRaw, proxy.ta.selectionEnd)
  if (
    start >= end ||
    insideInlineCode(editorState.activeRaw, start) ||
    applyInline(editorState.activeRaw, start, end, 'link').selectionOnly
  )
    return null
  return editorState.activeRaw.slice(start, end)
}
