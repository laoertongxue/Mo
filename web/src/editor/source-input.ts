import { sourceOf } from './block-source'
import { proxy } from './instance'
import type { BurstReason } from '../edit-burst'
import { tid, docState } from '../documents/session'
import { editorState, enqueueTabEdit, editTail } from './session'
import { commitSource } from './source'
import { srcMode, scroller, spacer, content } from '../app/dom'
import { readOnly } from './modes'
import { doRedo, doUndo } from './history'
import { surround } from '../writing'
import { smallSelection } from './selection-tools'
import { replaceEditorText } from './clipboard'
import { indentSelection } from './indent'
import { activateBlock } from './activation'
import { visualEndOffset } from '../caret-entry'
import { beginEmptyEdit } from './typing'
import { modalLayerOpen } from './focus'
import { changeTextSize } from './writing-actions'

export function wireSourceInput() {
  // 源码模式：整篇文档一个 textarea，改动同样走 edit 命令。
  // textarea 的 value 会被规范成 LF，所以这里存两份：raw（发给 Rust 的偏移用它）
  // 与 norm（textarea 持有它）。
  // 源码窗也有中文 IME：组字中间态不能逐键写入 Rust/撤销栈（否则 ⌘Z 会回到拼音）。
  let srcPaste = false
  let beforeComposition = ''
  const queueSourceCommit = (value: string, reason: BurstReason) => {
    const tab = tid()
    editorState.lastEdit = enqueueTabEdit(tab, () => commitSource(tab, value, reason))
  }
  srcMode.addEventListener('compositionstart', () => {
    if (editorState.srcComposing) return
    beforeComposition = srcMode.value
    editorState.srcComposing = true
  })
  srcMode.addEventListener('compositionend', () => {
    if (!editorState.srcComposing) return
    editorState.srcComposing = false
    const changed = beforeComposition !== srcMode.value
    beforeComposition = ''
    if (!changed) return
    // IME 确认（哪怕单字）单独成帧，不并入之前的键入 burst。
    queueSourceCommit(srcMode.value, 'ime-confirm')
  })
  srcMode.addEventListener('beforeinput', (e) => {
    const t = (e as InputEvent).inputType || ''
    if (editorState.srcComposing && (t === 'insertLineBreak' || t === 'insertParagraph')) e.preventDefault()
    srcPaste = t === 'insertFromPaste' || t === 'insertFromPasteAsQuotation' || t === 'insertFromDrop'
  })
  srcMode.addEventListener('input', (e) => {
    const confirmed = e.inputType === 'insertFromComposition'
    if (editorState.srcComposing || (e.isComposing && !confirmed)) return
    const pasted = srcPaste
    srcPaste = false
    if (confirmed) queueSourceCommit(srcMode.value, 'ime-confirm')
    else queueSourceCommit(srcMode.value, pasted ? 'paste' : 'input')
  })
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
  scroller.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || proxy.ime.isComposing || editorState.viewMode === 'source') return
    if (editorState.v.metaCount() !== 0) {
      if (e.target !== spacer && e.target !== scroller && e.target !== content) return
      const index = editorState.v.metaCount() - 1
      const last = editorState.v.nodeAt(index)
      if (!last || e.clientY < last.getBoundingClientRect().bottom) return
      e.preventDefault()
      const tab = tid()
      void sourceOf(index, tab).then((src) => {
        if (src !== null && tab === docState.curId && !editTail.has(tab))
          void activateBlock(index, src, visualEndOffset(src, editorState.v.metaAt(index)?.kind ?? 0))
      })
      return
    }
    const t = e.target as HTMLElement
    if (t.closest?.('.blk')) return
    e.preventDefault()
    beginEmptyEdit()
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
