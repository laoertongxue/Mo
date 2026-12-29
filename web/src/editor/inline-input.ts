import { inlineDelete, inlineMap, inlineStep } from '../inline-edit'
import { KIND } from '../virtual'
import { normToRaw, rawToNorm } from '../proxy'
import { configState } from '../settings/preferences'
import { cur } from '../documents/session'
import { clearSpan } from './actions'
import { editorState, selection } from './session'
import { proxy } from './instance'
import { readOnly } from './modes'
import { drawCaret } from './caret'
import { queueTyping, typingState } from './typing'

/** 折叠标记的普通段落按可见字素编辑。源码、显式展开标记和预编辑仍由原入口处理。 */
export function wireInlineInput() {
  const ta = proxy.ta
  let last: { run: typeof typingState.inputRun; value: string; text: string } | undefined
  function handle(key: string, shift: boolean) {
    const index = editorState.activeBlock
    const span = selection.spanSel
    if (editorState.viewMode === 'source' || readOnly || editorState.wholeDoc || index < 0 ||
        configState.prefs.revealInlineMarks || proxy.ime.isComposing || editorState.srcComposing ||
        (span && span.aBlock !== span.fBlock) || editorState.v.metaAt(index)?.kind !== KIND.PARAGRAPH) return false
    const src = ta.value
    if (!/[*_~=`\[]/.test(src) || src.includes('\n')) return false
    const el = editorState.v.nodeAt(index)?.querySelector(':scope > p')
    if (!el || el.querySelector('img,br,.md-inline-reveal,.md-math')) return false
    const rendered = last && last.value === src && last.run && last.run === typingState.inputRun
      ? last.text : src === editorState.activeNorm ? el.textContent : null
    const map = rendered && inlineMap(src, rendered)
    if (!map) return false
    const dir = key === 'ArrowLeft' || key === 'Backspace' ? -1 : 1
    const arrow = key === 'ArrowLeft' || key === 'ArrowRight'
    const a = span ? rawToNorm(editorState.activeRaw, Math.min(span.aRaw, span.fRaw)) : ta.selectionStart
    const b = span ? rawToNorm(editorState.activeRaw, Math.max(span.aRaw, span.fRaw)) : ta.selectionEnd
    if (arrow && (span || (!shift && a !== b))) return false
    const backward = ta.selectionDirection === 'backward'
    const at = backward ? a : b
    const edge = dir < 0 ? 0 : src.length
    const next = inlineStep(map, at, dir)
    if (a === b && next === null) {
      // 可见段首/尾外是隐藏标记。让普通跨段导航、退格合段从真实块边界继续。
      if (at !== edge && !span) {
        ta.setSelectionRange(edge, edge)
        editorState.caretRaw = normToRaw(editorState.activeRaw, edge)
        return !arrow && (dir < 0 ? index === 0 : index === editorState.v.metaCount() - 1)
      }
      return false
    }
    if (arrow) {
      if (next === null) return false
      const anchor = shift ? (backward ? b : a) : next
      ta.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), anchor > next ? 'backward' : 'forward')
      if (src === editorState.activeNorm) {
        editorState.caretRaw = normToRaw(editorState.activeRaw, next)
        const tab = cur()
        if (tab) tab.caretRaw = editorState.caretRaw
        drawCaret()
      }
      return true
    }
    const change = inlineDelete(map, a, b, dir)
    if (!change) return false
    clearSpan()
    proxy.setValue(change.value, change.at)
    queueTyping(change.value, performance.now(), a === b ? 'input' : 'selection', change.at)
    const pending = { run: typingState.inputRun, value: change.value, text: change.text }
    last = pending
    void pending.run?.tail?.then(() => { if (last === pending) last = undefined })
    return true
  }
  ta.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey ||
        !['Backspace','Delete','ArrowLeft','ArrowRight'].includes(e.key)) return
    if (handle(e.key, e.shiftKey)) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }, true)
  ta.addEventListener('beforeinput', e => {
    if (!e.cancelable || e.isComposing ||
        (e.inputType !== 'deleteContentBackward' && e.inputType !== 'deleteContentForward')) return
    if (handle(e.inputType === 'deleteContentBackward' ? 'Backspace' : 'Delete', false)) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }, true)
}
