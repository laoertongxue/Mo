import { blockMeta } from './block-source'
import { proxy } from './instance'
import { editorState, enqueueTabEdit } from './session'
import { readOnly } from './modes'
import { clearSpan } from './selection'
import { queueCaretEdit } from './replace-selection'
import { docState, tid } from '../documents/session'
import { invoke } from './document-channel.ts'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView, sourceState } from './source'
import { editingSource } from './focus'
import { rawToNorm } from '../proxy'
import { srcMode } from '../app/dom'

export async function doUndo() {
  clearSpan()
  await replayHistory('undo')
}

export async function doRedo() {
  clearSpan()
  await replayHistory('redo')
}

async function replayHistory(action: 'undo' | 'redo') {
  if (readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  const tab = tid()
  const replay = () => invoke<EditOut | null>(action, { tab })
  // 跨段删空后没有活动块，下一笔仍要等撤销返回原选区。保留非空全文选择的处理路径。
  const useCaret = editorState.wholeDoc ? editorState.v.metaCount() === 0 : editorState.activeBlock >= 0
  if (useCaret && !editingSource()) {
    queueCaretEdit(tab, replay)
    await editorState.lastEdit
    return
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const out = await replay()
    // 空栈没有变更，重新拉取全文会覆盖等待期间输入的内容。
    if (!out) return
    applyEdit(out, false, tab)
    await syncSourceView(tab, out, action)
    if (tab === docState.curId && editingSource() && !srcMode.pages?.active) {
      const range = out.restored_selection
      if (range) {
        srcMode.setSelectionRange(rawToNorm(sourceState.srcRaw, range.start), rawToNorm(sourceState.srcRaw, range.end),
          range.aBlock > range.fBlock ? 'backward' : 'forward')
        return
      }
      const start = blockMeta(tab, out.caret_block)?.u16_start ?? 0
      const pos = rawToNorm(sourceState.srcRaw, start + out.caret_u16)
      srcMode.setSelectionRange(pos, pos)
    }
  })
  await editorState.lastEdit
}
