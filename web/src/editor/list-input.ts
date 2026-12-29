import { cur, tid } from '../documents/session'
import { diff, normToRaw, rawToNorm } from '../proxy'
import { clearSpan, drawCaret } from './actions'
import { indentSelection } from './indent'
import { proxy } from './instance'
import { editorState, selection, editTail } from './session'
import { queueTyping, typingState } from './typing'

/** 用代理框里的最新选区调整列表。回包前连按 Tab、续写或输入都共用同一个差分基准。 */
export function indentActiveList(shift: boolean) {
  const tab = tid()
  const span = selection.spanSel
  const index = editorState.activeBlock
  const ta = proxy.ta
  if (proxy.ime.isComposing || editorState.srcComposing) return false
  // 不能用单块坐标覆盖跨块拖选，也不能把撤销前的旧块写回新落点。
  if (span && (span.aBlock !== index || span.fBlock !== index || ta.value !== editorState.activeNorm)) return true
  if (editTail.has(tab) && typingState.inputRun?.tail !== editTail.get(tab)) return true

  const a = span ? rawToNorm(editorState.activeRaw, span.aRaw) : ta.selectionStart
  const b = span ? rawToNorm(editorState.activeRaw, span.fRaw) : ta.selectionEnd
  const backward = span ? a > b : ta.selectionDirection === 'backward'
  const before = ta.value
  const change = indentSelection(before, a, b, shift, 'list')
  if (!change) return true
  if (span) clearSpan()
  const { value, start, end } = change
  const focus = backward ? start : end
  // 原生撤销落在替换区间末端。焦点后还有随行子项时，让末端落在末行正文后，
  // 避免撤销后继续键入把文字塞进子项的缩进或任务标记。
  let historyEnd = focus
  if (before.slice(before.length - value.length + focus) !== value.slice(focus)) {
    const d = diff(before, value)!
    const newline = value.indexOf('\n', d.start + d.text.length)
    historyEnd = newline < 0 ? value.length : newline
  }
  const select = () => ta.setSelectionRange(start, end, backward ? 'backward' : 'forward')
  proxy.setValue(value, focus)
  select()
  queueTyping(value, performance.now(), 'selection', historyEnd)
  const edit = editorState.lastEdit
  // 引擎默认落在最后一个改动处，可能是未选中子项的行首。只为最后一笔恢复选区。
  void edit?.then(() => {
    if (tab !== tid() || editorState.lastEdit !== edit || proxy.ime.isComposing ||
        editorState.activeNorm !== value || ta.value !== value || selection.spanSel) return
    select()
    editorState.caretRaw = normToRaw(editorState.activeRaw, focus)
    const t = cur()
    if (t) t.caretRaw = editorState.caretRaw
    drawCaret()
  })
  return true
}
