import { ImeGuard } from '../ime'
import type { BurstReason } from '../edit-burst'
import { tid } from '../documents/session'
import { editorState, enqueueTabEdit } from './session'
import { commitSource, queuePageInput, replaceSourceRange } from './source'
import { srcMode, scroller } from '../app/dom'
import { readOnly } from './modes'
import { doRedo, doUndo } from './history'
import { surround } from '../writing'
import { smallSelection } from './selection-tools'
import { copyRendered, cutSelection, replaceEditorText } from './clipboard'
import { indentSelection } from './indent'
import { modalLayerOpen } from './focus'
import { reportFailure } from '../app/status'
import { changeTextSize } from './writing-actions'

export function wireSourceInput() {
  // 大稿只把当前窗口交给输入框。组字、粘贴和编辑队列与小稿共用。
  // 源码窗也有中文 IME：组字中间态不能逐键写入 Rust/撤销栈（否则 ⌘Z 会回到拼音）。
  let srcPaste = false
  const queueSourceCommit = (value: string, reason: BurstReason) => {
    const tab = tid()
    const caretAfter = srcMode.selectionStart
    if (queuePageInput(value, reason, caretAfter)) return
    editorState.lastEdit = enqueueTabEdit(tab, () => commitSource(tab, value, reason, caretAfter))
  }
  srcMode.addEventListener('beforeinput', (e) => {
    const t = e.inputType
    srcPaste = t === 'insertFromPaste' || t === 'insertFromPasteAsQuotation' || t === 'insertFromDrop'
  })
  // 与正文共用确认和取消规则。取消组字时恢复原选区，禁止把暂时删除选区写入正文。
  const ime = new ImeGuard(srcMode, {
    onComposing: active => {
      editorState.srcComposing = active
      srcPaste = false
    },
    onCommit: (value, _at, reason) => {
      const pasted = srcPaste
      srcPaste = false
      queueSourceCommit(value, pasted && reason === 'input' ? 'paste' : reason)
    },
  })
  srcMode.addEventListener('mo-source-error', e => reportFailure((e as CustomEvent).detail))
  srcMode.addEventListener('mo-source-copy', () => void copyRendered())
  srcMode.addEventListener('mo-source-cut', () => void cutSelection())
  srcMode.addEventListener('mo-source-reset', () => ime.releaseCommittedText())
  srcMode.addEventListener('keydown', (e) => {
    if (editorState.srcComposing || e.isComposing || readOnly) return
    if ((e.metaKey || e.ctrlKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      e.stopPropagation()
      void (e.shiftKey || e.key.toLowerCase() === 'y' ? doRedo() : doUndo())
      return
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      e.key.length === 1 &&
      srcMode.selectionStart !== srcMode.selectionEnd
    ) {
      const wrapped = surround(e.key, smallSelection() ?? '')
      if (wrapped) {
        e.preventDefault()
        void replaceEditorText(wrapped)
        return
      }
    }
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return
    if (srcMode.pages?.clipped) {
      e.preventDefault()
      const pages = srcMode.pages
      const range = pages.selection()
      const page = pages.page
      void pages.read(range.start, range.end).then(text => {
        if (!page || pages.page !== page) return
        const norm = text.replace(/\r\n?/g,'\n')
        const next = indentSelection(norm,0,norm.length,e.shiftKey)
        if (!next) return
        const raw = (offset:number) => range.start + (page.crlf ? next.value.slice(0,offset).replace(/\n/g,'\r\n').length : offset)
        return replaceSourceRange(range,next.value,{start:raw(next.start),end:raw(next.end),direction:range.direction})
      }).catch(e=>pages.failure(e))
      return
    }
    const { value, selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = srcMode
    const next = indentSelection(value, selectionStart, selectionEnd, e.shiftKey)
    if (!next) {
      if (selectionStart !== selectionEnd) e.preventDefault()
      return
    }
    e.preventDefault()
    srcMode.value = next.value
    srcMode.setSelectionRange(next.start, next.end, selectionDirection)
    srcMode.scrollTop = scrollTop
    srcMode.scrollLeft = scrollLeft
    srcMode.dispatchEvent(new Event('input', { bubbles: true }))
  })
  let zoomAt = -Infinity
  scroller.addEventListener(
    'wheel',
    (e) => {
      if ((!e.ctrlKey && !e.metaKey) || !e.deltaY || e.altKey || modalLayerOpen()) return
      e.preventDefault()
      if (performance.now() - zoomAt < 85) return
      zoomAt = performance.now()
      changeTextSize(e.deltaY < 0 ? 1 : -1)
    },
    { passive: false },
  )
}
