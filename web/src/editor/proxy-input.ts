import { selection, editorState, editInflight } from './session'
import { installProxy, proxy } from './instance'
import { diff, normToRaw, normalizeSource } from '../proxy'
import { caretEl } from '../app/dom'
import { clearSpan } from './selection'
import { replaceSpan } from './replace-selection'
import { setPendingFromCommit, flushDeferredPatch } from './composition'
import { queueTyping } from './typing'
import { refreshSlashMenu, refreshWikilinkMenu } from './completion'
import { onKey, handleEnter } from './keyboard'
import { drawCaret } from './caret'
import { toolsBar } from './selection-tools'
import { overlayState } from './overlay'

let compositionBase = ''
export function wireProxy() {
  installProxy({
    onInput: (value, sel, reason) => {
      // 代理框仅持有焦点块，跨块拖选不能交给 textarea 的默认插入处理。
      if (selection.spanSel && reason === 'ime-confirm') {
        const change = diff(compositionBase, value)
        if (change?.text) void replaceSpan(change.text)
        return
      }
      if (selection.spanSel) clearSpan()
      setPendingFromCommit(value)
      const now = performance.now()
      const t0 = editorState.lastKeyDown > 0 && now - editorState.lastKeyDown < 200 ? editorState.lastKeyDown : now
      editorState.lastKeyDown = 0
      queueTyping(value, t0, reason)
      const caret = Number.isFinite(sel) ? sel : (proxy.ta.selectionStart ?? value.length)
      refreshSlashMenu(value, caret)
      void refreshWikilinkMenu(value, caret)
    },
    onKey: (e) => onKey(e),
    onEnter: (shift) => handleEnter(shift),
    onSelection: () => {
      // 组字期 textarea 选区含预编辑长度，不能用来推文档 caret。
      if (proxy.ime.isComposing) {
        drawCaret()
        return
      }
      editorState.caretRaw = normToRaw(editorState.activeRaw, proxy.ta.selectionStart ?? 0)
      // 在途 edit 会 scheduleDrawCaret；这里再画是旧 DOM 上的一帧，徒增双绘跳动。
      if (editInflight > 0) return
      drawCaret()
      const caret = proxy.ta.selectionStart ?? 0
      refreshSlashMenu(editorState.activeNorm, caret)
      void refreshWikilinkMenu(editorState.activeNorm, caret)
    },
    onComposing: (composing) => {
      if (composing) {
        compositionBase = proxy.ta.value
        toolsBar.hidden = true
      }
      caretEl.classList.toggle('composing', composing)
      if (!composing) {
        overlayState.imeComposingText = ''
        flushDeferredPatch()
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
}
