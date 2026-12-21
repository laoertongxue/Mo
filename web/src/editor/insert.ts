import { blockMeta } from './block-source'
import { readOnly } from './modes'
import { tid, docState } from '../documents/session'
import { editorState, enqueueTabEdit } from './session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { renderStats } from '../app/status'

export async function insertFootnote(): Promise<void> {
  if (readOnly) return
  const tab = tid()
  const block = editorState.activeBlock
  const offset = editorState.caretRaw
  const whole = editorState.wholeDoc
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (tab !== docState.curId || block !== editorState.activeBlock) return
    const fresh = await invoke<string>('get_document_text', { tab })
    let n = 1
    while (fresh.includes(`[^${n}]`)) n++
    const meta = !whole && block >= 0 ? blockMeta(tab, block) : undefined
    const at = meta ? Math.min(fresh.length, meta.u16_start + offset) : Math.min(fresh.length, offset)
    let out = await invoke<EditOut>('edit', {
      tab,
      start: fresh.length,
      end: fresh.length,
      text: `\n\n[^${n}]: `,
    })
    applyEdit(out, true, tab)
    out = await invoke<EditOut>('edit', {
      tab,
      start: at,
      end: at,
      text: `[^${n}]`,
    })
    applyEdit(out, false, tab)
  })
}

export async function insertToc(): Promise<void> {
  if (readOnly) return
  const tab = tid()
  const fresh = await invoke<string>('get_document_text', { tab })
  if (fresh.includes('[[toc]]')) {
    renderStats('这篇已经有目录')
    return
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const out = await invoke<EditOut>('edit', { tab, start: 0, end: 0, text: '[[toc]]\n\n' })
    applyEdit(out, false, tab)
  })
}
