import { SourceRevision } from './source-revision'
import { decodeOffThread } from './source-decode'
import { beginEmptyEdit, clearSpan, drawSpan, syncWholeSelection, activateBlock, editingSource, revealSourceOffset } from './actions'
import {
  selection,
  srcModeOn,
  setSourceVisible,
  takeMergeSeed,
  mergeOpenTabs,
  editTail,
  enqueueTabEdit,
  editorState,
  type ViewMode,
} from './session'
import { eolOf } from './block-source'
import { proxy } from './instance'
import { type BurstReason, isNoopEdit, burstMode } from '../edit-burst'
import { tabs, docState, tid, cur } from '../documents/session'
import { normalizeSource, diff, normToRaw, rawToNorm } from '../proxy'
import { invoke } from './document-channel.ts'
import type { EditOut, DocMeta, Tab } from '../app/types'
import { applyEdit } from './patch'
import { srcMode, scroller } from '../app/dom'
import { statusState, updateDocInfo, reportFailure } from '../app/status'
import { syncSrcButtons } from '../app/layout'
import type { SourceRange } from './source-pages'
import { slashMenu, wikilinkMenu } from './completion'

const lastSource = new SourceRevision()
window.addEventListener('mo-tab-changed', () => lastSource.clear())

/** 大稿在 Rust 按页压缩后用二进制传输，避免 WebKit 同时解码 IPC JSON 和多份全文。 */
export async function readSourceText(tab: string): Promise<string> {
  const t = tabs.find(item => item.id === tab)
  const gzip = !!t && t.byteLen >= 1024 * 1024 && typeof DecompressionStream !== 'undefined'
  if (gzip && t && typeof Worker !== 'undefined')
    return lastSource.read(t, () => loadSourceBytes(tab, true))
  return loadSourceBytes(tab, gzip)
}

async function loadSourceBytes(tab: string, gzip: boolean) {
  const result = await invoke<string | ArrayBuffer | number[]>('get_document_text', { tab, gzip })
  if (typeof result === 'string') return result
  const buffer = Array.isArray(result) ? Uint8Array.from(result) : result
  if (typeof Worker !== 'undefined') {
    try {
      return await decodeOffThread(buffer instanceof ArrayBuffer ? buffer : buffer.buffer)
    } catch {
      // Worker 加载失败后，原缓冲可能已经转移。重取会话的当前版本，不使用过期片段。
      return invoke<string>('get_document_text', { tab, gzip: false })
    }
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))
  // 原始 BOM 也是文稿内容，不能交给 Response.text() 自动剥离。
  const bytes = await new Response(stream).arrayBuffer()
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

/** 长稿每次只提交窗口内的增量。闭包保留原绑定，切页后不得用新文稿坐标重算。 */
export function queuePageInput(value: string, reason: BurstReason, caret: number) {
  const pages = srcMode.pages
  const tab = tid()
  if (!pages?.active || pages.tab !== tab) return false
  const input = pages.capture(value, caret)
  if (!input) return true
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const mode = burstMode(input.across ? 'selection' : reason, input.base, input.delta, takeMergeSeed())
    try {
      const result = await pages.commit(input, mode === 'merge', mode === 'seed')
      applyEdit(result.out, false, tab)
      if (mode !== 'off') mergeOpenTabs.add(tab)
      pages.finish(input, result)
    } catch (e) {
      input.owner.invalid = true
      if (tab === tid() && pages.tab === tab) {
        reportFailure('源码未提交，请确认后重试。' + String(e))
        await pages.show(tab, {start:input.start,end:input.start,direction:'none'})
      }
    }
  })
  return true
}

/** 已经固定的原始选区，适用于剪切、跨页替换和格式命令。 */
export async function replaceSourceRange(range: SourceRange, text: string, after?: SourceRange) {
  const pages = srcMode.pages
  const tab = tid()
  if (!pages?.active || pages.tab !== tab) return
  const page = pages.page!
  const version = page.version
  const value = page.crlf ? normalizeSource(text).replace(/\n/g, '\r\n') : normalizeSource(text)
  const at = range.start + value.length
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (pages.page !== page || page.version !== version || tab !== tid()) return
    const {out} = await invoke<{out:EditOut}>('source_edit', {
      tab, change:{version,start:range.start,end:range.end,text:value,merge:false,mergeSeed:false}
    })
    applyEdit(out, false, tab)
    if (tab === tid() && srcModeOn && pages.page === page)
      await pages.show(tab, after ?? {start:at,end:at,direction:'none'})
  })
  await editorState.lastEdit
}

/** 源码模式：差分对着上一笔已确认的全文，成功后才改 srcRaw 和待保存。 */
export async function commitSource(tab: string, value: string, reason: BurstReason = 'input', caretAfter?: number) {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  const baseRaw = t.fullRaw
  const baseNorm = normalizeSource(baseRaw)
  const d = diff(baseNorm, value, caretAfter)
  if (!d || isNoopEdit(baseNorm, d)) return
  lastSource.clear()
  const text = d.text.replace(/\n/g, eolOf(baseRaw))
  const start = normToRaw(baseRaw, d.start)
  const end = normToRaw(baseRaw, d.end)
  // 源码窗连续打字/退格也按 burst 合并撤销；IME 确认/粘贴不合并；切标签回来第一笔用 seed。
  const seed = takeMergeSeed()
  const mode = burstMode(reason, baseNorm, d, seed)
  const merge = mode === 'merge'
  const mergeSeed = mode === 'seed'
  const out = await invoke<EditOut>('edit', { tab, start, end, text, merge, mergeSeed })
  // LF 源码框已生成这一版全文。再拼一份相同内容会让 WebKit 同时保留两套大字符串。
  t.fullRaw = baseNorm === baseRaw && text === d.text && start === d.start && end === d.end
    ? value : baseRaw.slice(0, start) + text + baseRaw.slice(end)
  applyEdit(out, false, tab)
  t.sourceChange = undefined
  if (baseRaw.length >= 1024 * 1024 && !merge && !out.full && !out.line_delta &&
      text.length + end - start <= 4096 && tab === docState.curId && srcModeOn) {
    // JS 引擎可能让短子串引用整篇原文。复制成独立的小字符串，随标签清除。
    const remove = Array.from(text).join('')
    const insert = Array.from(baseRaw.slice(start, end)).join('')
    if (!/[\r\n\u200b]/.test(remove + insert)) {
      t.sourceChange = { action: 'undo', rev: t.rev, at: start, remove, insert }
    }
  }
  if (mode !== 'off') mergeOpenTabs.add(tab)
  if (tab === docState.curId && srcModeOn) {
    sourceState.srcRaw = t.fullRaw
    sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
  }
}

/** 仅当 Rust 回传的整段源码与这笔替换逐字一致时复用。合并帧、段界变化和保存清理均回读。 */
export function replaySourceChange(t: Tab, out: EditOut, action: 'undo' | 'redo'): string | undefined {
  const change = t.sourceChange
  t.sourceChange = undefined
  if (!change || change.action !== action || t.rev !== change.rev + 1 ||
      out.full || out.line_delta || out.restored_selection) return
  const { at, remove, insert } = change
  const raw = t.fullRaw
  const from = out.caret_block_u16
  const caret = at + insert.length
  if (at < from || from + out.caret_u16 !== caret ||
      out.u16_delta !== insert.length - remove.length || !raw.startsWith(remove, at)) return
  const block = out.caret_source
  const local = at - from
  if (local + insert.length > block.length ||
      !block.startsWith(insert, local) ||
      !raw.startsWith(block.slice(0, local), from) ||
      !raw.startsWith(block.slice(local + insert.length), at + remove.length)) return
  t.sourceChange = { action: action === 'undo' ? 'redo' : 'undo', rev: t.rev, at, remove: insert, insert: remove }
  return raw.slice(0, at) + insert + raw.slice(at + remove.length)
}

/** 源码框不经过代理差分的那些编辑（撤销、替换、插图）落地后，把框和全文对齐到 Rust。 */
export async function syncSourceView(tab: string, out?: EditOut, action?: 'undo' | 'redo') {
  if (!srcModeOn || tab !== docState.curId) return
  const t = tabs.find((x) => x.id === tab)
  if (srcMode.pages?.tab === tab && srcMode.pages.active) {
    const range = out?.restored_selection
    const caret = out ? out.caret_block_u16 + out.caret_u16 : 0
    const next: SourceRange = range
      ? {start:range.start,end:range.end,direction:range.aBlock > range.fBlock ? 'backward' : 'forward'}
      : out ? {start:caret,end:caret,direction:'none'} : srcMode.pages.selection()
    await srcMode.pages.show(tab, next)
    return
  }
  const replay = t?.sourceChange && out && action ? replaySourceChange(t, out, action) : undefined
  const text = replay ?? await readSourceText(tab)
  if (!srcModeOn || tab !== docState.curId) return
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

/** 源码和分栏再次打开时会从当前 Rust 会话取原文。全选和排队中的差分仍需要自己的基线。 */
export function releaseSourceCopy(t: (typeof tabs)[number]) {
  if (t.whole || (t === cur() && (srcModeOn || editorState.wholeDoc))) return
  t.sourceChange = undefined
  const pending = editTail.get(t.id)
  if (pending) {
    const after = () => {
      if (t !== cur() && !t.whole && !editTail.has(t.id)) t.fullRaw = ''
    }
    void pending.then(after, after)
    return
  }
  t.fullRaw = ''
}
/** 源码窗是否打开（纯源码或分栏左侧）。兼容旧判断。 */

let viewVersion = 0
let requestedView = 0
let sourceFrame = 0

function refreshView(version: number, focus: boolean) {
  if (sourceFrame) cancelAnimationFrame(sourceFrame)
  const tab = docState.curId
  sourceFrame = requestAnimationFrame(() => {
    sourceFrame = 0
    if (version !== viewVersion || docState.curId !== tab) return
    editorState.v?.update()
    if (focus) proxy.ta.focus({ preventScroll: true })
  })
}

// 两种编辑面共享的是原文 UTF-16 范围。代理框只持有一块，textarea 又把 CRLF 折为 LF。
function bodyRange() {
  if (editorState.wholeDoc) return {
    pos: 0, end: cur()?.wholeExtent ?? cur()?.fullRaw.length ?? 0, direction: proxy.ta.selectionDirection,
  }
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

async function loadSourcePane(version: number, selection: SourceRange): Promise<void> {
  const tab = tid()
  const current = cur()
  if (!current) return
  if (current.byteLen >= 1024 * 1024 && srcMode.pages) {
    await srcMode.pages.show(tab, selection)
    if (current !== cur() || version !== viewVersion || !srcModeOn) return
    current.fullRaw = sourceState.srcRaw = sourceState.srcNorm = ''
    current.whole = editorState.wholeDoc = false
    current.wholeExtent = undefined
    current.sourceChange = undefined
    if (editorState.viewMode === 'source') clearSpan()
    syncWholeSelection()
    return
  }
  let raw: string
  // 解压期间右侧正文仍可编辑，不能用先前的快照覆盖新修订。
  for (;;) {
    await editTail.get(tab)
    if (version !== viewVersion || current !== cur() || !srcModeOn) return
    const rev = current.rev
    raw = await readSourceText(tab)
    if (version !== viewVersion || current !== cur() || !srcModeOn) return
    if (rev === current.rev && !editTail.has(tab)) break
  }
  sourceState.srcRaw = raw
  sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
  const t = tabs.find((x) => x.id === tab)
  if (t) {
    t.fullRaw = sourceState.srcRaw
    t.wholeExtent = undefined
    t.whole = false
  }
  editorState.wholeDoc = false
  if (editorState.viewMode === 'source') clearSpan()
  syncWholeSelection()
  srcMode.value = sourceState.srcNorm
}

async function leaveSourceOnlyState(version: number): Promise<void> {
  const tab = tid()
  const t = cur()
  // applyEdit 同步维护当前块表。仅在确认引用仍然相同时复用，先结算延迟的偏移。
  const ready = t && t.byteLen >= 1024 * 1024 && editorState.v.ownsBlocks(t.blocks)
  if (ready) editorState.v.commitU16()
  const meta = ready ? { blocks: t.blocks } : await invoke<DocMeta>('doc_meta', { tab })
  if (version !== viewVersion || tab !== docState.curId) return
  if (t) t.blocks = meta.blocks
  statusState.docCharsCache = -1
  if (meta.blocks.length === 0) {
    editorState.v.setBlocks([])
    await editorState.v.whenSettled()
    if (version !== viewVersion || tab !== docState.curId) return
    beginEmptyEdit()
    return
  }
  const absolute = srcMode.pages?.active ? srcMode.pages.selection() : undefined
  const left = absolute?.start ?? normToRaw(sourceState.srcRaw, srcMode.selectionStart)
  const right = absolute?.end ?? normToRaw(sourceState.srcRaw, srcMode.selectionEnd)
  const direction = absolute?.direction ?? srcMode.selectionDirection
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
  if (left === 0 && right === (srcMode.pages?.page?.extent ?? sourceState.srcRaw.length)) {
    // 全文选区包含段间空行及文件末尾换行，不能压缩成首尾两块的可见范围。
    editorState.wholeDoc = true
    editorState.activeBlock = -1
    editorState.activeRaw = sourceState.srcRaw
    editorState.activeNorm = absolute ? '\ufffc' : sourceState.srcNorm
    editorState.caretRaw = backward ? left : right
    if (t) {
      t.whole = true
      t.wholeExtent = absolute ? right : undefined
    }
    proxy.selectDocument(editorState.activeNorm, direction)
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
  const global = fromSource && srcMode.pages?.active ? srcMode.pages.selection() : undefined
  const { pos, end, direction } = global ? {pos:global.start,end:global.end,direction:global.direction} : fromSource ? {
    pos: normToRaw(sourceState.srcRaw, srcMode.selectionStart),
    end: normToRaw(sourceState.srcRaw, srcMode.selectionEnd),
    direction: srcMode.selectionDirection,
  } : bodyRange()
  const percent = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight)
  editorState.viewMode = mode
  setSourceVisible(mode !== 'wysiwyg')
  srcMode.inert = false
  syncSrcButtons()
  slashMenu.hide()
  wikilinkMenu.hide()

  if (srcModeOn) {
    // 源码与分栏使用同一份、已确认的基线，不为同一修订重新跨进程传输全文。
    const reuse = prev !== 'wysiwyg' && (srcMode.pages?.tab === tab ||
      (cur()?.fullRaw === sourceState.srcRaw && sourceState.srcNorm === srcMode.value && sourceState.srcRaw.length > 0))
    if (!reuse) {
      srcMode.inert = true
      try {
        await loadSourcePane(version, {start:pos,end,direction})
      } catch (error) {
        if (version !== viewVersion || tab !== docState.curId) return
        editorState.viewMode = prev
        setSourceVisible(prev !== 'wysiwyg')
        syncSrcButtons()
        throw error
      } finally {
        if (version === viewVersion) srcMode.inert = false
      }
    }
    if (version !== viewVersion || tab !== docState.curId || mode !== editorState.viewMode) return
    if (srcMode.pages?.active) {
      await srcMode.pages.select(pos, end, direction)
      if (mode === 'source') srcMode.focus({ preventScroll: true })
    } else {
      const at = rawToNorm(sourceState.srcRaw, pos)
      if (mode === 'source') revealSourceOffset(at)
      srcMode.setSelectionRange(at, rawToNorm(sourceState.srcRaw, end), direction)
      if (!fromSource) srcMode.scrollTop = percent * Math.max(0, srcMode.scrollHeight - srcMode.clientHeight)
    }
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
    refreshView(version, false)
    return
  }

  // wysiwyg
  if (fromSource) await leaveSourceOnlyState(version)
  else if (prev === 'split') {
    // 分栏里可能改过源码：块表已由 applyEdit 更新，只需清掉源码窗焦点态
    statusState.docCharsCache = -1
  }
  if (version !== viewVersion || tab !== docState.curId) return
  srcMode.pages?.close()
  // 选区、方向和光标已经换算完成；不让隐藏的 textarea 继续持有大稿。
  sourceState.srcRaw = ''
  sourceState.srcNorm = ''
  if (srcMode.value) srcMode.value = ''
  const current = cur()
  if (current) releaseSourceCopy(current)
  updateDocInfo()
  refreshView(version, true)
}

export async function toggleSourceMode(on?: boolean): Promise<void> {
  const want = on ?? editorState.viewMode !== 'source'
  await setViewMode(want ? 'source' : 'wysiwyg')
}

export async function toggleSplitPreview(on?: boolean): Promise<void> {
  const want = on ?? editorState.viewMode !== 'split'
  await setViewMode(want ? 'split' : 'wysiwyg')
}
