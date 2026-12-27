import { selection, editorState, editInflight } from './session'
import { installProxy, proxy } from './instance'
import { diff, normToRaw, normalizeSource } from '../proxy'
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

let compositionBase = ''
export function wireProxy() {
  let paintedCommit = false
  installProxy({
    onInput: (value, sel, reason) => {
      // 代理框仅持有焦点块，跨块拖选不能交给 textarea 的默认插入处理。
      if (selection.spanSel) {
        const text = reason === 'ime-confirm'
          ? proxy.ime.replacementText(compositionBase, value) ?? diff(compositionBase, value, sel)?.text
          : diff(editorState.activeNorm, value, sel)?.text
        if (text !== undefined && (text || reason !== 'ime-confirm')) {
          void replaceSpan(text)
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
        flushDeferredPatch()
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
}
