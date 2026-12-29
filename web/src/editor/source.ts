import { beginEmptyEdit, clearSpan, drawSpan, syncWholeSelection, activateBlock, editingSource, revealSourceOffset } from './actions'
import {
  selection,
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
export async function commitSource(tab: string, value: string, reason: BurstReason = 'input', caretAfter?: number) {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  const baseRaw = t.fullRaw
  const baseNorm = normalizeSource(baseRaw)
  const d = diff(baseNorm, value, caretAfter)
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

let viewVersion = 0
let requestedView = 0

// 两种编辑面共享的是原文 UTF-16 范围。代理框只持有一块，textarea 又把 CRLF 折为 LF。
function bodyRange() {
  const offset = (i: number) => i < 0 ? 0 : editorState.v.metaAt(i)?.u16_start ?? 0
  const span = selection.spanSel
  if (span) {
    const anchor = offset(span.aBlock) + span.aRaw
    const focus = offset(span.fBlock) + span.fRaw
    return { pos: Math.min(anchor, focus), end: Math.max(anchor, focus),
      direction: anchor > focus ? 'backward' as const : 'forward' as const }
  }
  if (editorState.atDocumentEnd) {
    const pos = cur()?.paragraphEnd?.offset ?? 0
    return { pos, end: pos, direction: 'none' as const }
  }
  const base = offset(editorState.activeBlock)
  const ta = proxy.ta
  if (ta.selectionStart !== ta.selectionEnd && ta.value === editorState.activeNorm) {
    return {
      pos: base + normToRaw(editorState.activeRaw, ta.selectionStart),
      end: base + normToRaw(editorState.activeRaw, ta.selectionEnd),
      direction: ta.selectionDirection,
    }
  }
  const pos = base + editorState.caretRaw
  return { pos, end: pos, direction: 'none' as const }
}

async function loadSourcePane(version: number): Promise<void> {
  const tab = tid()
  await editTail.get(tab)
  const raw = await invoke<string>('get_document_text', { tab })
  if (version !== viewVersion || docState.curId !== tab || !srcModeOn) return
  sourceState.srcRaw = raw
  sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
  const t = tabs.find((x) => x.id === tab)
  if (t) {
    t.fullRaw = sourceState.srcRaw
    t.whole = false
  }
  editorState.wholeDoc = false
  if (editorState.viewMode === 'source') clearSpan()
  syncWholeSelection()
  srcMode.value = sourceState.srcNorm
}

async function leaveSourceOnlyState(version: number): Promise<void> {
  const tab = tid()
  const meta = await invoke<DocMeta>('doc_meta', { tab })
  if (version !== viewVersion || tab !== docState.curId) return
  const t = cur()
  if (t) t.blocks = meta.blocks
  statusState.docCharsCache = -1
  if (meta.blocks.length === 0) {
    editorState.v.setBlocks([])
    await editorState.v.whenSettled()
    if (version !== viewVersion || tab !== docState.curId) return
    beginEmptyEdit()
    return
  }
  const left = normToRaw(sourceState.srcRaw, srcMode.selectionStart)
  const right = normToRaw(sourceState.srcRaw, srcMode.selectionEnd)
  const direction = srcMode.selectionDirection
  const backward = direction === 'backward'
  const locate = (at: number) => {
    let lo = 0, hi = meta.blocks.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (meta.blocks[mid].u16_start <= at) lo = mid
      else hi = mid
    }
    return { block: lo, raw: Math.max(0, at - meta.blocks[lo].u16_start) }
  }
  const anchor = locate(backward ? right : left)
  const focus = locate(backward ? left : right)
  const index = focus.block
  editorState.v.setBlocks(meta.blocks)
  await editorState.v.scrollToBlock(index)
  if (version !== viewVersion || tab !== docState.curId) return
  const src = await invoke<string | null>('get_block_source', { tab, index })
  if (version !== viewVersion || tab !== docState.curId) return
  if (src === null) return beginEmptyEdit()
  await activateBlock(index, src, Math.min(src.length, focus.raw))
  if (version !== viewVersion || tab !== docState.curId || left === right || editorState.viewMode !== 'wysiwyg') return
  if (left === 0 && right === sourceState.srcRaw.length) {
    // 全文选区包含段间空行及文件末尾换行，不能压缩成首尾两块的可见范围。
    editorState.wholeDoc = true
    editorState.activeBlock = -1
    editorState.activeRaw = sourceState.srcRaw
    editorState.activeNorm = sourceState.srcNorm
    editorState.caretRaw = backward ? left : right
    if (t) t.whole = true
    proxy.setValue(sourceState.srcNorm, 0)
    proxy.ta.setSelectionRange(0, sourceState.srcNorm.length, direction)
    syncWholeSelection()
  } else if (anchor.block === focus.block) {
    const base = meta.blocks[index].u16_start
    proxy.ta.setSelectionRange(rawToNorm(src, left - base), rawToNorm(src, right - base), direction)
  } else {
    selection.spanSel = { aBlock: anchor.block, aRaw: anchor.raw, fBlock: focus.block, fRaw: focus.raw }
  }
  void drawSpan()
}

export async function setViewMode(mode: ViewMode): Promise<void> {
  const request = ++requestedView
  const prev = editorState.viewMode
  if (mode === prev) {
    syncSrcButtons()
    return
  }
  if (proxy.ime.isComposing || editorState.srcComposing) return
  const tab = docState.curId
  const fromSource = editingSource() || (editorState.viewMode === 'split' && editorState.splitLastSource)
  do {
    await editTail.get(tab)
    if (request !== requestedView || tab !== docState.curId || prev !== editorState.viewMode ||
        proxy.ime.isComposing || editorState.srcComposing) return
  } while (editTail.has(tab))
  const version = ++viewVersion
  const { pos, end, direction } = fromSource ? {
    pos: normToRaw(sourceState.srcRaw, srcMode.selectionStart),
    end: normToRaw(sourceState.srcRaw, srcMode.selectionEnd),
    direction: srcMode.selectionDirection,
  } : bodyRange()
  const percent = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight)
  editorState.viewMode = mode
  setSourceVisible(mode !== 'wysiwyg')
  syncSrcButtons()
  slashMenu.hide()
  wikilinkMenu.hide()

  if (srcModeOn) {
    await loadSourcePane(version)
    if (version !== viewVersion || tab !== docState.curId || mode !== editorState.viewMode) return
    const at = rawToNorm(sourceState.srcRaw, pos)
    if (mode === 'source') revealSourceOffset(at)
    srcMode.setSelectionRange(at, rawToNorm(sourceState.srcRaw, end), direction)
    if (!fromSource) srcMode.scrollTop = percent * Math.max(0, srcMode.scrollHeight - srcMode.clientHeight)
  }
  if (mode === 'source') {
    updateDocInfo()
    return
  }

  if (mode === 'split') {
    if (prev === 'source') {
      await leaveSourceOnlyState(version)
      if (version !== viewVersion || tab !== docState.curId || mode !== editorState.viewMode) return
      srcMode.focus({ preventScroll: true })
      editorState.splitLastSource = true
    }
    updateDocInfo()
    requestAnimationFrame(() => editorState.v?.update())
    return
  }

  // wysiwyg
  if (fromSource) await leaveSourceOnlyState(version)
  else if (prev === 'split') {
    // 分栏里可能改过源码：块表已由 applyEdit 更新，只需清掉源码窗焦点态
    statusState.docCharsCache = -1
  }
  if (version !== viewVersion || tab !== docState.curId) return
  updateDocInfo()
  requestAnimationFrame(() => {
    if (version !== viewVersion || tab !== docState.curId) return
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
