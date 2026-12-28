import { showCard } from './actions'
import { selection, editorState, editTail } from './session'
import { blockMeta } from './block-source'
import { proxy } from './instance'
import { selectionBar } from '../writing-ui'
import { INLINE_ITEMS } from './commands'
import { hasEditorSelection, editingSource } from './focus'
import { runInline } from './formatting'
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
export const toolsBar = selectionBar(INLINE_ITEMS, (cmd) => {
  toolsBar.hidden = true
  if (!hasEditorSelection() || proxy.ime.isComposing) return
  if (cmd === 'card') void showCard()
  else void runInline(cmd)
})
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
  for (const mark of overlay.querySelectorAll<HTMLElement>('.md-sel:not(.whole-sel)')) {
    const r = mark.getBoundingClientRect()
    if (r.bottom >= host.top && r.top < host.bottom) {
      anchor = r
      break
    }
  }
  if (!anchor) {
    toolsBar.hidden = true
    return
  }
  const multi = selection.spanSel && selection.spanSel.aBlock !== selection.spanSel.fBlock
  for (const btn of toolsBar.querySelectorAll<HTMLButtonElement>('button')) {
    btn.disabled = !!multi && btn.dataset.action === 'link'
  }
  toolsBar.hidden = false
  const x = anchor.left + (anchor.width - toolsBar.offsetWidth) / 2
  const y = anchor.top - toolsBar.offsetHeight - 8
  toolsBar.style.left = Math.max(8, Math.min(window.innerWidth - toolsBar.offsetWidth - 8, x)) + 'px'
  toolsBar.style.top =
    Math.min(window.innerHeight - toolsBar.offsetHeight - 8, y < host.top ? anchor.bottom + 8 : y) + 'px'
}
scroller.addEventListener(
  'scroll',
  () => {
    if (!toolsBar.hidden) refreshSelectionTools()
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
