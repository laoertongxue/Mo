import { beginEmptyEdit, syncWholeSelection, activateBlock, editingSource, revealSourceOffset } from './actions'
import {
  srcModeOn,
  setSourceVisible,
  takeMergeSeed,
  mergeOpenTabs,
  editTail,
  editorState,
  type ViewMode,
} from './session'
import { eolOf } from './block-source'
import { proxy } from './instance'
import { type BurstReason, isNoopEdit, burstMode } from '../edit-burst'
import { tabs, docState, tid, cur } from '../documents/session'
import { normalizeSource, diff, normToRaw, rawToNorm } from '../proxy'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut, DocMeta } from '../app/types'
import { applyEdit } from './patch'
import { srcMode, scroller } from '../app/dom'
import { statusState, updateDocInfo } from '../app/status'
import { syncSrcButtons } from '../app/layout'
import { slashMenu, wikilinkMenu } from './completion'

/** 源码模式：差分对着上一笔已确认的全文，成功后才改 srcRaw 和待保存。 */
export async function commitSource(tab: string, value: string, reason: BurstReason = 'input') {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  const baseRaw = t.fullRaw
  const baseNorm = normalizeSource(baseRaw)
  const d = diff(baseNorm, value)
  if (!d || isNoopEdit(baseNorm, d)) return
  const text = d.text.replace(/\n/g, eolOf(baseRaw))
  const start = normToRaw(baseRaw, d.start)
  const end = normToRaw(baseRaw, d.end)
  // 源码窗连续打字/退格也按 burst 合并撤销；IME 确认/粘贴不合并；切标签回来第一笔用 seed。
  const seed = takeMergeSeed()
  const mode = burstMode(reason, baseNorm, d, seed)
  const merge = mode === 'merge'
  const mergeSeed = mode === 'seed'
  const out = await invoke<EditOut>('edit', { tab, start, end, text, merge, mergeSeed })
  t.fullRaw = baseRaw.slice(0, start) + text + baseRaw.slice(end)
  applyEdit(out, false, tab)
  if (mode !== 'off') mergeOpenTabs.add(tab)
  if (tab === docState.curId && srcModeOn) {
    sourceState.srcRaw = t.fullRaw
    sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
  }
}

/** 源码框不经过代理差分的那些编辑（撤销、替换、插图）落地后，把框和全文对齐到 Rust。 */
export async function syncSourceView(tab: string) {
  if (!srcModeOn || tab !== docState.curId) return
  const text = await invoke<string>('get_document_text', { tab })
  if (!srcModeOn || tab !== docState.curId) return
  const t = tabs.find((x) => x.id === tab)
  if (t) t.fullRaw = text
  sourceState.srcRaw = text
  sourceState.srcNorm = normalizeSource(text)
  const sel = srcMode.selectionStart ?? sourceState.srcNorm.length
  srcMode.value = sourceState.srcNorm
  const at = Math.min(sel, sourceState.srcNorm.length)
  srcMode.setSelectionRange(at, at)
}

export const sourceState = {
  // --- 视图：所见即所得 / 源码 / 分栏预览 ---------------------------------
  srcRaw: '',
  srcNorm: '',
}
/** 源码窗是否打开（纯源码或分栏左侧）。兼容旧判断。 */

async function loadSourcePane(): Promise<void> {
  const tab = tid()
  await editTail.get(tab)
  const raw = await invoke<string>('get_document_text', { tab })
  if (docState.curId !== tab || !srcModeOn) return
  sourceState.srcRaw = raw
  sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
  const t = tabs.find((x) => x.id === tab)
  if (t) {
    t.fullRaw = sourceState.srcRaw
    t.whole = false
  }
  editorState.wholeDoc = false
  syncWholeSelection()
  srcMode.value = sourceState.srcNorm
}

async function leaveSourceOnlyState(): Promise<void> {
  const tab = tid()
  const meta = await invoke<DocMeta>('doc_meta', { tab })
  if (tab !== docState.curId) return
  const t = cur()
  if (t) t.blocks = meta.blocks
  statusState.docCharsCache = -1
  if (meta.blocks.length === 0) {
    editorState.v.setBlocks([])
    await editorState.v.whenSettled()
    beginEmptyEdit()
    return
  }
  // 回到源码光标所在块，而不是把 activeBlock 留成 -1（否则打字全丢进代理框）。
  const rawOff = normToRaw(sourceState.srcRaw, srcMode.selectionStart ?? 0)
  let index = 0
  for (let i = 0; i < meta.blocks.length; i++) {
    if ((meta.blocks[i]?.u16_start ?? 0) <= rawOff) index = i
    else break
  }
  const start = meta.blocks[index]?.u16_start ?? 0
  scroller.scrollTop = scroller.scrollTop || 0 // no-op; keep scroll from previous view
  editorState.v.setBlocks(meta.blocks)
  await editorState.v.scrollToBlock(index)
  if (tab !== docState.curId) return
  const src = await invoke<string | null>('get_block_source', { tab, index })
  if (tab !== docState.curId) return
  if (src !== null) await activateBlock(index, src, Math.max(0, Math.min(src.length, rawOff - start)))
  else beginEmptyEdit()
}

export async function setViewMode(mode: ViewMode): Promise<void> {
  const prev = editorState.viewMode
  if (mode === prev) {
    syncSrcButtons()
    return
  }
  if (proxy.ime.isComposing || editorState.srcComposing) return
  const tab = docState.curId
  const fromSource = editingSource() || (editorState.viewMode === 'split' && editorState.splitLastSource)
  await editTail.get(tab)
  if (tab !== docState.curId || prev !== editorState.viewMode) return
  const pos = fromSource
    ? normToRaw(sourceState.srcRaw, srcMode.selectionStart)
    : (editorState.v.metaAt(editorState.activeBlock)?.u16_start ?? 0) + editorState.caretRaw
  const percent = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight)
  editorState.viewMode = mode
  setSourceVisible(mode !== 'wysiwyg')
  syncSrcButtons()
  slashMenu.hide()
  wikilinkMenu.hide()

  if (srcModeOn) {
    await loadSourcePane()
    if (tab !== docState.curId || mode !== editorState.viewMode) return
    const at = rawToNorm(sourceState.srcRaw, pos)
    srcMode.setSelectionRange(at, at)
    if (!fromSource) srcMode.scrollTop = percent * Math.max(0, srcMode.scrollHeight - srcMode.clientHeight)
  }
  if (mode === 'source') {
    revealSourceOffset(rawToNorm(sourceState.srcRaw, pos))
    updateDocInfo()
    return
  }

  if (mode === 'split') {
    if (prev === 'source') await leaveSourceOnlyState()
    updateDocInfo()
    requestAnimationFrame(() => editorState.v?.update())
    return
  }

  // wysiwyg
  if (fromSource) await leaveSourceOnlyState()
  else if (prev === 'split') {
    // 分栏里可能改过源码：块表已由 applyEdit 更新，只需清掉源码窗焦点态
    statusState.docCharsCache = -1
  }
  updateDocInfo()
  requestAnimationFrame(() => {
    editorState.v?.update()
    proxy.ta.focus({ preventScroll: true })
  })
}

export async function toggleSourceMode(on?: boolean): Promise<void> {
  const want = on ?? editorState.viewMode !== 'source'
  await setViewMode(want ? 'source' : 'wysiwyg')
}

export async function toggleSplitPreview(on?: boolean): Promise<void> {
  const want = on ?? editorState.viewMode !== 'split'
  await setViewMode(want ? 'split' : 'wysiwyg')
}
