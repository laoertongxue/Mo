import { selection, editorState, editTail, enqueueTabEdit } from './session'
import { eolOf } from './block-source'
import { proxy } from './instance'
import { readOnly } from './modes'
import { spanOrdered } from '../editor-context'
import { clearSpan } from './selection'
import { tid } from '../documents/session'
import { normalizeSource, rawToNorm } from '../proxy'
import { queueTyping } from './typing'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'

export async function replaceSpan(text: string) {
  if (readOnly) return
  const ord = spanOrdered(selection.spanSel)
  if (!ord || (ord.b0 === ord.b1 && ord.r0 === ord.r1)) {
    clearSpan()
    return
  }
  const tab = tid()
  const m0 = editorState.v.metaAt(ord.b0)
  const m1 = editorState.v.metaAt(ord.b1)
  if (!m0 || !m1) return
  const start = m0.u16_start + ord.r0
  const end = m1.u16_start + ord.r1
  const inserted = normalizeSource(text).replace(/\n/g, eolOf(editorState.activeRaw))
  if (ord.b0 === ord.b1 && editorState.activeBlock === ord.b0 && !editTail.has(tab) && !editorState.wholeDoc) {
    // 同段选区替换与后续连打共用代理基准，避免第二键把旧选区带回来。
    const value = normalizeSource(
      editorState.activeRaw.slice(0, ord.r0) + inserted + editorState.activeRaw.slice(ord.r1),
    )
    clearSpan()
    proxy.setValue(value, rawToNorm(editorState.activeRaw, ord.r0) + normalizeSource(inserted).length)
    queueTyping(value, performance.now(), 'paste')
    return
  }
  clearSpan()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const out = await invoke<EditOut>('edit', { tab, start, end, text: inserted })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
}
