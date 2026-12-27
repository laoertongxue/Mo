import { blockMeta } from './block-source'
import { proxy } from './instance'
import { editorState, enqueueTabEdit } from './session'
import { readOnly } from './modes'
import { clearSpan } from './selection'
import { docState, tid } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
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
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const out = await invoke<EditOut | null>(action, { tab })
    // 空栈没有变更，重新拉取全文会覆盖等待期间输入的内容。
    if (!out) return
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId && editingSource()) {
      const start = blockMeta(tab, out.caret_block)?.u16_start ?? 0
      const pos = rawToNorm(sourceState.srcRaw, start + out.caret_u16)
      srcMode.setSelectionRange(pos, pos)
    }
  })
  await editorState.lastEdit
}
