import { readBlockWindow, absoluteChange } from './block-window'
import { clearSpan } from './actions'
import { selection, editorState, enqueueTabEdit, editTail } from './session'
import { blockMeta } from './block-source'
import { proxy } from './instance'
import { rawToNorm, normToRaw, normalizeSource } from '../proxy'
import { drawCaret } from './caret'
import { type InlineCommand, type InlineResult, applyInline } from '../inline-format'
import { canChangeBlock, changeSelectionBlock, type SelectionBlock } from './selection-block'
import { readOnly } from './modes'
import { spanOrdered } from '../editor-context'
import { editingSource } from './focus'
import { tid, docState } from '../documents/session'
import { srcMode } from '../app/dom'
import { commitSource, syncSourceView, queuePageInput, replaceSourceRange } from './source'
import { typingState, queueTyping } from './typing'
import { KIND } from '../virtual'
import { renderStats } from '../app/status'
import { invoke } from '@tauri-apps/api/core'
import { type TextChange, combineChanges } from '../writing'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { clickRange } from '../editing'
import { visualStartOffset, visualEndOffset } from '../caret-entry'

export function handleFormatChord(e: KeyboardEvent): boolean {
  if (e.altKey) return false
  const k = e.key.toLowerCase()
  if (k === 'b' && !e.shiftKey) {
    void runInline('bold')
    return true
  }
  if (k === 'i' && !e.shiftKey) {
    void runInline('italic')
    return true
  }
  if (k === 'x' && e.shiftKey) {
    void runInline('strike')
    return true
  }
  if (k === 'h' && e.shiftKey) {
    void runInline('highlight')
    return true
  }
  if (e.code === 'Backquote' && e.shiftKey) {
    void runInline('inline-code')
    return true
  }
  if (!e.shiftKey && (k === '\\' || e.code === 'Backslash')) {
    void runInline('clear-format')
    return true
  }
  return false
}

export function placeProxySel(raw: string, selStart: number, selEnd: number, backward = false): void {
  const ns = rawToNorm(raw, Math.max(0, Math.min(selStart, raw.length)))
  const ne = rawToNorm(raw, Math.max(0, Math.min(selEnd, raw.length)))
  proxy.ta.setSelectionRange(Math.min(ns, ne), Math.max(ns, ne), backward ? 'backward' : undefined)
  editorState.caretRaw = Math.min(selStart, raw.length)
  drawCaret()
}

function backwardSelection() {
  const span = selection.spanSel
  return span ? span.aRaw > span.fRaw : proxy.ta.selectionDirection === 'backward'
}

export async function runInline(cmd: InlineCommand): Promise<void> {
  if (readOnly || proxy.ime.isComposing || editorState.srcComposing) return
  const backward = backwardSelection()
  const ord = spanOrdered(selection.spanSel)
  clearSpan()
  if (editingSource()) {
    const tab = tid()
    const pages = srcMode.pages
    if (pages?.clipped && pages.page) {
      const range = pages.selection()
      const current = pages.page
      const selected = await pages.read(range.start, range.end)
      if (current !== pages.page || tab !== tid()) return
      const result = applyInline(selected, 0, selected.length, cmd)
      const after = {start:range.start+result.selStart,end:range.start+result.selEnd,direction:range.direction}
      if (result.selectionOnly) return pages.select(after.start, after.end)
      const updated = selected.slice(0,result.start)+result.text+selected.slice(result.end)
      return replaceSourceRange(range, updated, after)
    }
    const norm = srcMode.value
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    const r = applyInline(norm, a, b, cmd)
    if (r.selectionOnly) {
      srcMode.setSelectionRange(r.selStart, r.selEnd)
      return
    }
    srcMode.setRangeText(r.text, r.start, r.end, 'end')
    srcMode.setSelectionRange(r.selStart, r.selEnd)
    const value = srcMode.value
    if (!queuePageInput(value, 'paste', srcMode.selectionStart))
      editorState.lastEdit = enqueueTabEdit(tab, () => commitSource(tab, value, 'paste'))
    await editorState.lastEdit
    return
  }
  if (ord && !(ord.b0 === ord.b1 && ord.r0 === ord.r1) && ord.b0 !== ord.b1) {
    await runInlineSpan(cmd, ord)
    return
  }
  if (editorState.activeBlock < 0 && (!editorState.wholeDoc || (proxy.ta.value && !typingState.inputRun))) return
  const tab = tid()
  const index = editorState.activeBlock
  // 前序为按键时，代理中的最新文本与队列共享一个基准，可立即把光标放进标记。
  // 其他命令先等 Rust 提交后再取选区。
  const typing = typingState.inputRun?.tab === tab && typingState.inputRun.tail === editTail.get(tab)
  if (!typing && editTail.has(tab)) await editTail.get(tab)
  if (editorState.activeBlock !== index || tid() !== tab) return
  const inlineKind = blockMeta(tab, index)?.kind
  if (inlineKind === KIND.CODE || inlineKind === KIND.HTML) {
    renderStats('代码块 / HTML 块里不能加行内格式')
    return
  }
  const raw = typing ? proxy.ta.value : editorState.activeRaw
  if (raw.trim().startsWith('$$') && raw.trim().endsWith('$$')) {
    renderStats('公式块里不能加行内格式，请直接编辑公式源码')
    return
  }
  const a = ord?.r0 ?? normToRaw(raw, proxy.ta.selectionStart)
  const b = ord?.r1 ?? normToRaw(raw, proxy.ta.selectionEnd)
  const empty = raw === '\u200b' && a === 0 && b === 1
  const r = empty ? applyInline('', 0, 0, cmd) : applyInline(raw, a, b, cmd)
  if (empty) r.end = 1
  await commitBodyFormat(tab, raw, r, backward)
}

// 浮条以选区为准，不能按当前光标只改拖选的最后一项。
export async function runSelectionBlock(cmd: SelectionBlock) {
  if (readOnly || editingSource() || editorState.wholeDoc || proxy.ime.isComposing || editorState.srcComposing) return
  const tab = tid()
  const index = editorState.activeBlock
  const ord = spanOrdered(selection.spanSel)
  if (ord && ord.b0 !== ord.b1) {
    await runInlineSpan({ block: cmd }, ord)
    return
  }
  const kind = blockMeta(tab, index)?.kind
  if (kind === undefined || index < 0 || (ord && ord.b0 !== index)) return
  const raw = editorState.activeRaw
  const a = ord?.r0 ?? normToRaw(raw, proxy.ta.selectionStart)
  const b = ord?.r1 ?? normToRaw(raw, proxy.ta.selectionEnd)
  if (a >= b || proxy.ta.value !== editorState.activeNorm) return
  const r = changeSelectionBlock(raw, kind, a, b, cmd)
  if (!r) return
  const backward = backwardSelection()
  clearSpan()
  await commitBodyFormat(tab, raw, r, backward)
}

async function commitBodyFormat(tab: string, raw: string, r: InlineResult, backward: boolean) {
  proxy.ta.focus({ preventScroll: true })
  if (r.selectionOnly) {
    placeProxySel(raw, r.selStart, r.selEnd, backward)
    return
  }
  const next = raw.slice(0, r.start) + r.text + raw.slice(r.end)
  const norm = normalizeSource(next)
  const lo = rawToNorm(next, r.selStart)
  const hi = rawToNorm(next, r.selEnd)
  proxy.ta.value = norm
  proxy.ta.setSelectionRange(lo, hi, backward ? 'backward' : 'forward')
  queueTyping(norm, performance.now(), 'paste')
  const op = editorState.lastEdit
  await op
  if (
    tab === docState.curId &&
    op === editorState.lastEdit &&
    editorState.activeNorm === norm &&
    !proxy.ime.isComposing
  ) {
    placeProxySel(editorState.activeRaw, normToRaw(editorState.activeRaw, lo), normToRaw(editorState.activeRaw, hi), backward)
  }
}

async function runInlineSpan(
  cmd: InlineCommand | { block: SelectionBlock },
  ord: { b0: number; r0: number; b1: number; r1: number },
): Promise<void> {
  const tab = tid()
  if (cmd === 'link') return renderStats('请在一个段落内选择链接文字')
  for (let i = ord.b0; i <= ord.b1; i++) {
    const kind = blockMeta(tab, i)?.kind
    if (typeof cmd === 'object') {
      if (!canChangeBlock(kind)) return renderStats('选区含有不能转换的块')
    } else if (kind !== KIND.PARAGRAPH) {
      renderStats('跨块格式只支持普通段落；列表/标题/代码块请逐块选择')
      return
    }
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const {text:raw, origin, starts} = await readBlockWindow(tab, i => blockMeta(tab,i), ord.b0, ord.b1)
    if (docState.curId !== tab) return
    const changes: TextChange[] = []
    for (let i = ord.b0; i <= ord.b1; i++) {
      const start = starts[i - ord.b0]
      const next = starts[i - ord.b0 + 1] ?? raw.length
      const src = raw.slice(start, next).replace(/[\r\n]+$/, '')
      const a = i === ord.b0 ? ord.r0 : 0
      const b = i === ord.b1 ? ord.r1 : src.length
      if (b <= a) continue
      const r = typeof cmd === 'object'
        ? changeSelectionBlock(src, blockMeta(tab, i)!.kind, a, b, cmd.block)
        : applyInline(src, a, b, cmd)
      if (!r) return renderStats('选区含有不能转换的块')
      if (!r.selectionOnly) changes.push({ start: start + r.start, end: start + r.end, text: r.text })
    }
    const local = combineChanges(raw, changes)
    if (!local) return
    const change = absoluteChange(local,origin)
    if (typeof cmd === 'object') clearSpan()
    const out = await invoke<EditOut>('edit', { tab, ...change })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId) proxy.ta.focus({ preventScroll: true })
  })
  await editorState.lastEdit
}

export function selectClickedText(clicks: number) {
  const kind = editorState.v.metaAt(editorState.activeBlock)?.kind ?? KIND.PARAGRAPH
  const range = clickRange(
    editorState.activeRaw,
    editorState.caretRaw,
    clicks,
    visualStartOffset(editorState.activeRaw, kind),
    visualEndOffset(editorState.activeRaw, kind),
  )
  if (!range) return
  clearSpan()
  placeProxySel(editorState.activeRaw, range.start, range.end)
}

export function selectAroundCaret(re: RegExp): void {
  if (editorState.activeBlock < 0) return
  const src = editorState.activeRaw
  const at = editorState.caretRaw
  re.lastIndex = 0
  let m: RegExpExecArray | null
  const flags = re.flags.includes('g') ? re : new RegExp(re.source, re.flags + 'g')
  while ((m = flags.exec(src))) {
    const end = m.index + m[0].length
    if (at >= m.index && at <= end) {
      placeProxySel(src, m.index, end)
      proxy.ta.focus({ preventScroll: true })
      return
    }
  }
}
