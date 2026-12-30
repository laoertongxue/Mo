import { cur } from '../documents/session'
import { selection, editorState, editInflight } from './session'
import { installProxy, proxy } from './instance'
import { diff, normToRaw, normalizeSource, rawToNorm } from '../proxy'
import { explainCellSelection, selectedCells } from './table-input'
import { afterGrapheme, caretBoundary } from '../caret-boundary'
import { KIND } from '../virtual'
import { caretEl } from '../app/dom'
import { clearSpan } from './selection'
import { insertAfterPending, replaceSpan } from './replace-selection'
import { setPendingFromCommit, flushDeferredPatch } from './composition'
import { queueTyping } from './typing'
import { refreshSlashMenu, refreshWikilinkMenu } from './completion'
import { onKey, handleDelete, handleEnter } from './keyboard'
import { drawCaret } from './caret'
import { toolsBar } from './selection-tools'
import { overlayState } from './overlay'

export function wireProxy() {
  let compositionBase = ''
  let paintedCommit = false
  let typedRange: { block: number; base: string; start: number; end: number; backward: boolean } | undefined
  const flushCompositionPatch = () => {
    const range = overlayState.deferredPatch?.restored_selection
    if (range) {
      // 撤销在组字中途返回。代理框已按新焦点重定位，取上屏串也要用同一段作基准。
      compositionBase = editorState.activeNorm
      const { aBlock, aRaw, fBlock, fRaw } = range
      selection.spanSel = { aBlock, aRaw, fBlock, fRaw }
    }
    flushDeferredPatch()
  }
  installProxy({
    onInput: (value, sel, reason) => {
      const range = typedRange
      typedRange = undefined
      // 确认先于 onComposing(false)。先恢复块表和选区，取消时则留给结束回调恢复。
      if (reason === 'ime-confirm' && overlayState.deferredPatch?.restored_selection) flushCompositionPatch()
      // 不可取消的 input / 组字确认也不得把整片选区当作拖动起点处的一次追加。
      if (reason !== 'paste' && selectedCells()) {
        proxy.setValue(editorState.activeNorm, rawToNorm(editorState.activeRaw, editorState.caretRaw))
        explainCellSelection()
        return
      }
      // 原生选区被覆盖后已经折叠。42 → 45 的首键是 4，按公共前缀求差会误认为只删掉了 2。
      if (range && reason === 'input' && !selection.spanSel && range.block === editorState.activeBlock &&
          range.base === editorState.activeNorm && sel > range.start &&
          value.slice(0, range.start) === range.base.slice(0, range.start) &&
          value.slice(sel) === range.base.slice(range.end)) {
        const left = normToRaw(editorState.activeRaw, range.start)
        const right = normToRaw(editorState.activeRaw, range.end)
        selection.spanSel = {
          aBlock: range.block, aRaw: range.backward ? right : left,
          fBlock: range.block, fRaw: range.backward ? left : right,
        }
        void replaceSpan(value.slice(range.start, sel), 'input')
        return
      }
      // 代理框仅持有焦点块，跨块拖选不能交给 textarea 的默认插入处理。
      if (selection.spanSel) {
        const text = reason === 'ime-confirm'
          ? proxy.ime.replacementText(compositionBase, value) ?? diff(compositionBase, value, sel)?.text
          : diff(editorState.activeNorm, value, sel)?.text
        if (text !== undefined && (text || reason !== 'ime-confirm')) {
          // WebKit 的首键可能只有有效的 input（keydown 为 Process/229）。
          void replaceSpan(text, reason === 'input' ? 'input' : 'selection')
          return
        }
        if (reason === 'ime-confirm') return
      }
      if (selection.spanSel) clearSpan()
      if (editorState.lastEdit && insertAfterPending(value, sel, reason)) return
      setPendingFromCommit(value)
      if (reason === 'ime-confirm') paintedCommit = true
      const now = performance.now()
      const t0 = editorState.lastKeyDown > 0 && now - editorState.lastKeyDown < 200 ? editorState.lastKeyDown : now
      editorState.lastKeyDown = 0
      queueTyping(value, t0, reason, sel)
      const caret = Number.isFinite(sel) ? sel : (proxy.ta.selectionStart ?? value.length)
      refreshSlashMenu(value, caret)
      void refreshWikilinkMenu(value, caret)
    },
    onKey: (e) => onKey(e),
    onDelete: (dir) => handleDelete(dir),
    onEnter: (shift) => handleEnter(shift),
    onSelection: () => {
      // 组字期 textarea 选区含预编辑长度，不能用来推文档 caret。
      if (proxy.ime.isComposing) return
      const ta = proxy.ta
      if (editInflight > 0 && ta.value !== editorState.activeNorm) return
      if (!selection.spanSel && !editorState.wholeDoc && ta.value === editorState.activeNorm &&
          editorState.v.metaAt(editorState.activeBlock)?.kind === KIND.PARAGRAPH) {
        const { value, selectionStart: a, selectionEnd: b, selectionDirection } = ta
        // 原生方向键若停在字素内部，按移动方向贴边。选区两端与删除范围一致。
        if (a === b) {
          const forward = normToRaw(editorState.activeRaw, a) > editorState.caretRaw
          const at = forward ? afterGrapheme(value, a) : caretBoundary(value, a)
          if (at !== a) ta.setSelectionRange(at, at)
        } else {
          const start = caretBoundary(value, a)
          const end = afterGrapheme(value, b)
          if (a !== start || b !== end) ta.setSelectionRange(start, end, selectionDirection)
        }
      }
      if (editorState.wholeDoc && (cur()?.wholeExtent !== undefined || editorState.activeNorm.length >= 1024 * 1024)) {
        editorState.caretRaw = ta.selectionDirection === 'backward' ? 0 : cur()?.wholeExtent ?? editorState.activeRaw.length
        return
      }
      const caret = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd
      editorState.caretRaw = normToRaw(editorState.activeRaw, caret)
      // 在途 edit 会 scheduleDrawCaret；这里再画是旧 DOM 上的一帧，徒增双绘跳动。
      if (editInflight > 0) return
      drawCaret()
      refreshSlashMenu(editorState.activeNorm, caret)
      void refreshWikilinkMenu(editorState.activeNorm, caret)
    },
    onComposing: (composing) => {
      if (composing) {
        typedRange = undefined
        paintedCommit = false
        compositionBase = proxy.ta.value
        toolsBar.hidden = true
      }
      caretEl.classList.toggle('composing', composing)
      // 预编辑首字由 onPreedit 同步绘制。不要在首字前重排已定位的代理框。
      if (composing && overlayState.lastCaretGeom && !overlayState.imePendingText) return
      if (!composing) {
        overlayState.imeComposingText = ''
        // 普通确认已经同步定位过待提交文字。跨段替换和延迟补丁仍需重新定位。
        const repaint = !paintedCommit || !!overlayState.deferredPatch
        flushCompositionPatch()
        if (!repaint) return
      }
      drawCaret()
    },
    onPreedit: (text, at) => {
      overlayState.imeComposingText = text
      if (!overlayState.imePendingText) {
        overlayState.imeComposingAt = at
        const base = overlayState.paintBaseRaw || editorState.activeRaw
        editorState.caretRaw = normToRaw(base, Math.min(at, normalizeSource(base).length))
      }
      drawCaret()
    },
  })
  proxy.ta.addEventListener('beforeinput', event => {
    typedRange = undefined
    if (event.inputType !== 'insertText' || event.defaultPrevented || event.isComposing || proxy.ime.isComposing ||
        editorState.wholeDoc || selection.spanSel || editorState.activeBlock < 0) return
    const { value, selectionStart: start, selectionEnd: end, selectionDirection } = proxy.ta
    if (start === end || value !== editorState.activeNorm || value.slice(start, end) === '\u200b') return
    typedRange = { block: editorState.activeBlock, base: value, start, end, backward: selectionDirection === 'backward' }
  })
}
