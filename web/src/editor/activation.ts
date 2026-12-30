import { caretBoundary } from '../caret-boundary'
import { clearSpan } from './actions'
import { selection, editorState, editTail, enqueueTabEdit, srcModeOn } from './session'
import { sourceOf, mountedSource } from './block-source'
import { proxy } from './instance'
import { docState, cur } from '../documents/session'
import { typingState, type InputRun } from './typing'
import { tableState, clearCellRange } from './tables'
import { clearInlineReveal, drawCaret } from './caret'
import { normalizeSource, rawToNorm } from '../proxy'
import { overlayState } from './overlay'
import { clampCaretOffset, visualStartOffset } from '../caret-entry'
import { clearImeOverlay } from './composition'
import { applyFocusMark, readOnly } from './modes'
import { updateDirtyUI, reportFailure } from '../app/status'
import { scheduleMathBar } from './math'
import { KIND } from '../virtual'
import { pointToSource } from '../caret'

/** 激活某块并把光标放到指定偏移（块内、原始源码空间）。 */
export async function activateBlock(index: number, src: string, caret: number, focus = true, keepSpan = false, keepView = false) {
  if (proxy.ime.isComposing) return
  const origin = docState.curId
  const tail = index > 0 && index === editorState.v.metaCount() && src === '' && cur()?.paragraphEnd
  let blk = editorState.v.nodeAt(index)
  // 读到别处后重开时，远处的编辑点只绑定输入框，不把阅读视口拉回去。
  if (!blk && !tail && !keepView) {
    // 切标签/退源码模式时目标块可能还不在旧视口窗口里：先滚过去再挂载。
    await editorState.v.scrollToBlock(index)
    if (origin !== docState.curId) return
    blk = editorState.v.nodeAt(index)
  }
  if (!blk && !tail && (!keepView || !editorState.v.metaAt(index))) return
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
  if (t) {
    t.whole = false
    t.wholeExtent = undefined
    if (!srcModeOn && !editTail.has(t.id)) t.fullRaw = ''
    // 刚退出全选时，标签快照也可能仍指向整篇原文。
    t.activeBlock = index
    t.activeRaw = src
    t.activeNorm = editorState.activeNorm
    t.caretRaw = editorState.caretRaw
  }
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
  if (blk?.querySelector('.md-fm')) {
    if (t) t.fmOpen = true
    editorState.v.setFrontMatterOpen(true)
    blk.classList.remove('fm-collapsed')
    const btn = blk.querySelector('.fm-toggle')
    if (btn) btn.textContent = '收起文件开头'
    editorState.v.remeasure(index)
  }
}

function hitOffset(blk: HTMLElement, src: string, kind: number, x: number, y: number) {
  if (src.endsWith('\n')) {
    const line = blk.querySelector('p > [data-mo-line-end]:last-child')?.getBoundingClientRect()
    if (line && y >= line.top - 2 && y <= line.bottom + 2) return src.length
  }
  const at = pointToSource(blk, src, x, y) ?? visualStartOffset(src, kind)
  return caretBoundary(src, clampCaretOffset(src, kind, at))
}

/** 点击当下优先同步激活已挂载的原文。不能让同一帧的新输入落到上一段。 */
export async function activateAt(index: number, x: number, y: number) {
  const owner = cur()
  const blk = editorState.v.nodeAt(index)
  const meta = owner?.blocks[index]
  if (!owner || !blk || !meta || proxy.ime.isComposing) return
  const tab = owner.id
  const seq = selection.dragSeq
  const current = () => cur() === owner && seq === selection.dragSeq && editorState.viewMode !== 'source'
  const cached = index === editorState.activeBlock && !editorState.wholeDoc
    ? editorState.activeRaw : mountedSource(blk, meta)
  if (cached !== undefined && !editTail.has(tab)) {
    return activateBlock(index, cached, hitOffset(blk, cached, meta.kind, x, y))
  }
  if (readOnly) {
    const src = await sourceOf(index, tab)
    if (src != null && current()) await activateBlock(index, src, hitOffset(blk, src, meta.kind, x, y))
    return
  }
  // 较长或刚刚重挂的块可能还未取得源码。为新点击预留队列位置，首字先进入空代理，
  // 在真实文稿上只插入新增部分；取到原文时不得再用旧句子覆盖它。
  const run: InputRun = { tab, start: -1, raw: '', whole: false, newParagraph: meta.kind === KIND.PARAGRAPH }
  clearSpan()
  proxy.setValue('', 0)
  proxy.ta.focus({ preventScroll: true })
  const job = enqueueTabEdit(tab, async () => {
    const live = owner.blocks[index] === meta ? index : owner.blocks.indexOf(meta)
    if (live < 0 || readOnly) return
    const src = cached ?? await sourceOf(live, tab)
    if (src === null || owner.blocks[live] !== meta) return
    const element = editorState.v.nodeAt(live)
    if (!element || !current()) return
    const at = hitOffset(element, src, meta.kind, x, y)
    run.start = (editorState.v.metaAt(live)?.u16_start ?? meta.u16_start) + at
    if (run.tail !== tail || typingState.inputRun !== run) return
    if (proxy.ime.isComposing) {
      editorState.activeBlock = live
      editorState.wholeDoc = owner.whole = false
      editorState.activeRaw = overlayState.paintBaseRaw = src
      editorState.activeNorm = normalizeSource(src)
      editorState.caretRaw = at
      proxy.ime.deferCaret(editorState.activeNorm, rawToNorm(src, at))
    } else await activateBlock(live, src, at)
  })
  const tail = editTail.get(tab)!
  run.tail = tail
  typingState.inputRun = run
  try {
    await job
  } catch (error) {
    if (current()) reportFailure('读取段落失败 · ' + String(error))
  } finally {
    if (typingState.inputRun === run && run.tail === tail) typingState.inputRun = undefined
    if (current() && run.start < 0 && !proxy.ime.isComposing) {
      proxy.setValue(editorState.activeNorm, rawToNorm(editorState.activeRaw, editorState.caretRaw))
      if (run.tail !== tail) reportFailure('文稿已变化，未能定位这次输入，请重新点击目标段落')
    }
  }
}
