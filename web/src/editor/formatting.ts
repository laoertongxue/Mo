import { clearSpan } from './actions'
import { selection, editorState, enqueueTabEdit, editTail } from './session'
import { blockMeta } from './block-source'
import { proxy } from './instance'
import { rawToNorm, normToRaw, normalizeSource } from '../proxy'
import { drawCaret } from './caret'
import { type InlineCommand, applyInline } from '../inline-format'
import { readOnly } from './modes'
import { spanOrdered } from '../editor-context'
import { editingSource } from './focus'
import { tid, docState } from '../documents/session'
import { srcMode } from '../app/dom'
import { commitSource, syncSourceView } from './source'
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

export function placeProxySel(raw: string, selStart: number, selEnd: number): void {
  const ns = rawToNorm(raw, Math.max(0, Math.min(selStart, raw.length)))
  const ne = rawToNorm(raw, Math.max(0, Math.min(selEnd, raw.length)))
  proxy.ta.setSelectionRange(Math.min(ns, ne), Math.max(ns, ne))
  editorState.caretRaw = Math.min(selStart, raw.length)
  drawCaret()
}

export async function runInline(cmd: InlineCommand): Promise<void> {
  if (readOnly || proxy.ime.isComposing || editorState.srcComposing) return
  const ord = spanOrdered(selection.spanSel)
  clearSpan()
  if (editingSource()) {
    const tab = tid()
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
  proxy.ta.focus({ preventScroll: true })
  if (r.selectionOnly) {
    placeProxySel(raw, r.selStart, r.selEnd)
    return
  }
  const next = raw.slice(0, r.start) + r.text + raw.slice(r.end)
  const norm = normalizeSource(next)
  const lo = rawToNorm(next, r.selStart)
  const hi = rawToNorm(next, r.selEnd)
  proxy.ta.value = norm
  proxy.ta.setSelectionRange(lo, hi)
  queueTyping(norm, performance.now(), 'paste')
  const op = editorState.lastEdit
  await op
  if (
    tab === docState.curId &&
    op === editorState.lastEdit &&
    editorState.activeNorm === norm &&
    !proxy.ime.isComposing
  ) {
    placeProxySel(editorState.activeRaw, normToRaw(editorState.activeRaw, lo), normToRaw(editorState.activeRaw, hi))
  }
}

async function runInlineSpan(
  cmd: InlineCommand,
  ord: { b0: number; r0: number; b1: number; r1: number },
): Promise<void> {
  const tab = tid()
  if (cmd === 'link') return renderStats('请在一个段落内选择链接文字')
  for (let i = ord.b0; i <= ord.b1; i++) {
    if (blockMeta(tab, i)?.kind !== KIND.PARAGRAPH) {
      renderStats('跨块格式只支持普通段落；列表/标题/代码块请逐块选择')
      return
    }
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const raw = await invoke<string>('get_document_text', { tab })
    if (docState.curId !== tab) return
    const changes: TextChange[] = []
    for (let i = ord.b0; i <= ord.b1; i++) {
      const start = blockMeta(tab, i)!.u16_start
      const next = blockMeta(tab, i + 1)?.u16_start ?? raw.length
      const src = raw.slice(start, next).replace(/[\r\n]+$/, '')
      const a = i === ord.b0 ? ord.r0 : 0
      const b = i === ord.b1 ? ord.r1 : src.length
      if (b <= a) continue
      const r = applyInline(src, a, b, cmd)
      if (!r.selectionOnly) changes.push({ start: start + r.start, end: start + r.end, text: r.text })
    }
    const change = combineChanges(raw, changes)
    if (!change) return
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
