import { blockMeta } from './block-source'
import { readOnly } from './modes'
import { cur, tid, docState } from '../documents/session'
import { editorState, enqueueTabEdit } from './session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { renderStats } from '../app/status'
import { srcMode } from '../app/dom'
import { editingSource } from './focus'
import { normToRaw } from '../proxy'
import { queueCaretEdit } from './replace-selection'
import { syncSourceView } from './source'

export async function insertFootnote(): Promise<void> {
  if (readOnly) return
  const tab = tid()
  const block = editorState.activeBlock
  const offset = editorState.caretRaw
  const whole = editorState.wholeDoc
  const source = editingSource() || (editorState.viewMode === 'split' && editorState.splitLastSource)
  const absolute = srcMode.pages?.active ? srcMode.pages.selection().start : undefined
  const sourceAt = srcMode.selectionStart
  queueCaretEdit(tab, async () => {
    if (readOnly || tab !== docState.curId || (!source && block !== editorState.activeBlock)) return
    const fresh = await invoke<string>('get_document_text', { tab })
    if (tab !== docState.curId) return
    let n = 1
    while (fresh.includes(`[^${n}]`)) n++
    const meta = !whole && block >= 0 ? blockMeta(tab, block) : undefined
    const tail = !source && editorState.atDocumentEnd ? cur()?.paragraphEnd : undefined
    const at = source ? absolute ?? normToRaw(fresh, sourceAt) : tail?.offset ?? Math.min(fresh.length, (meta?.u16_start ?? 0) + offset)
    const eol = fresh.match(/\r\n|\n|\r/)?.[0] ?? '\n'
    // 引用与定义共用一次版本校验和撤销。快照保留原有混合换行。
    const marked = fresh.slice(0, at) + (tail?.prefix ?? '') + `[^${n}]` + fresh.slice(at)
    const gap = marked.endsWith(eol + eol) ? '' : marked.endsWith(eol) ? eol : eol + eol
    return invoke<EditOut>('edit', {
      tab, start: 0, end: fresh.length, snapshotSource: fresh,
      text: marked + gap + `[^${n}]: `,
    })
  })
  await editorState.lastEdit
  if (source && tab === docState.curId && editorState.viewMode !== 'wysiwyg') {
    if (srcMode.pages?.page) return srcMode.pages.select(srcMode.pages.page.extent)
    srcMode.setSelectionRange(srcMode.value.length, srcMode.value.length)
    srcMode.scrollTop = srcMode.scrollHeight
  }
}

export async function insertToc(): Promise<void> {
  if (readOnly) return
  const tab = tid()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (readOnly || tab !== docState.curId) return
    const fresh = await invoke<string>('get_document_text', { tab })
    if (fresh.includes('[[toc]]')) return renderStats('这篇已经有目录')
    const out = await invoke<EditOut>('edit', { tab, start: 0, end: 0, text: '[[toc]]\n\n' })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
}
