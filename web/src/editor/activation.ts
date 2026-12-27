import { caretBoundary } from '../caret-boundary'
import { clearSpan } from './actions'
import { selection, editorState } from './session'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { tid, docState, cur } from '../documents/session'
import { typingState } from './typing'
import { tableState, clearCellRange } from './tables'
import { clearInlineReveal, drawCaret } from './caret'
import { normalizeSource, rawToNorm } from '../proxy'
import { overlayState } from './overlay'
import { clampCaretOffset, visualStartOffset } from '../caret-entry'
import { clearImeOverlay } from './composition'
import { applyFocusMark } from './modes'
import { updateDirtyUI } from '../app/status'
import { scheduleMathBar } from './math'
import { pointToSource } from '../caret'

/** 激活某块并把光标放到指定偏移（块内、原始源码空间）。 */
export async function activateBlock(index: number, src: string, caret: number, focus = true, keepSpan = false) {
  if (proxy.ime.isComposing) return
  const origin = docState.curId
  let blk = editorState.v.nodeAt(index)
  if (!blk) {
    // 切标签/退源码模式时目标块可能还不在旧视口窗口里：先滚过去再挂载。
    await editorState.v.scrollToBlock(index)
    if (origin !== docState.curId) return
    blk = editorState.v.nodeAt(index)
  }
  if (!blk) return
  typingState.inputRun = undefined
  if (!keepSpan) clearSpan()
  if (tableState.cellRange && tableState.cellRange.index !== index) clearCellRange()
  clearInlineReveal()
  editorState.activeBlock = index
  editorState.activeRaw = src
  editorState.activeNorm = normalizeSource(src)
  overlayState.paintBaseRaw = src
  editorState.caretRaw = caretBoundary(src, clampCaretOffset(src, editorState.v.metaAt(index)?.kind ?? 0, caret))
  editorState.wholeDoc = false
  const t = cur()
  if (t) t.whole = false
  clearImeOverlay(false)
  overlayState.deferredPatch = null
  proxy.setValue(editorState.activeNorm, rawToNorm(editorState.activeRaw, editorState.caretRaw))
  // `focus=false`：查找面板在用的时候**不能抢焦点** ——
  // 焦点一走，用户接着打的字就打到文档里去了（查找框里打字却改到了正文）。
  if (focus) proxy.ta.focus({ preventScroll: true })
  applyFocusMark()
  drawCaret()
  updateDirtyUI()
  // 激活新块后重排公式编辑条：公式块弹出，非公式块收起旧编辑条并恢复高度。
  scheduleMathBar()
  if (blk.querySelector('.md-fm')) {
    if (t) t.fmOpen = true
    editorState.v.setFrontMatterOpen(true)
    blk.classList.remove('fm-collapsed')
    const btn = blk.querySelector('.fm-toggle')
    if (btn) btn.textContent = '收起文件开头'
    editorState.v.remeasure(index)
  }
}

/** 点击渲染层 → 换算成源码偏移 → 激活该块。 */
export async function activateAt(index: number, x: number, y: number) {
  if (proxy.ime.isComposing) return
  const tab = tid()
  const seq = selection.dragSeq
  const src = await sourceOf(index, tab)
  if (src === null || tab !== docState.curId || seq !== selection.dragSeq) return
  const blk = editorState.v.nodeAt(index)
  if (!blk) return
  // 点空白/图片/空代码块等无文本位置：不要回退 raw 0（标题/列表/代码/HTML 会插到结构标记前）；
  // 落到可见内容起点（空围栏/空列表项在标记之后，HTML 在首字或末尾）。
  const kind = editorState.v.metaAt(index)?.kind ?? 0
  await activateBlock(index, src, pointToSource(blk, src, x, y) ?? visualStartOffset(src, kind))
}
