import { eolOf, blockMeta } from './block-source'
import { proxy } from './instance'
import { type BlockCommand, sourceLineSpan, rewrite, findTarget } from '../paragraph'
import { readOnly } from './modes'
import { clearSpan } from './selection'
import { editingSource } from './focus'
import { tid, docState, cur } from '../documents/session'
import { srcMode } from '../app/dom'
import { normToRaw } from '../proxy'
import { sourceState, syncSourceView, replaceSourceRange } from './source'
import { editorState, enqueueTabEdit } from './session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { tableCellStartAtIndex } from '../markup-edit'
import { KIND } from '../virtual'
import { chooseTableSize } from '../ui/table-size'
import { renderStats } from '../app/status'

// --- 段落命令 + 右键菜单 -----------------------------------------------

/**
 * 执行一个段落命令：把当前段落改写成另一种块（标题 / 列表 / 引用 / 代码块…）。
 *
 * 走的是**同一条 edit 路径**（全局 UTF-16 区间）→ 撤销/重做、块表更新、
 * 光标映射全都自动生效，不需要另建历史机制。
 */
export async function runBlockCommand(cmd: BlockCommand) {
  if (readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  const sourceView = editingSource()
  const owner = cur()
  const visit = editorState.historyVisit
  const revision = owner?.rev
  const template = cmd === 'table' ? await chooseTableSize() : null
  if (cmd === 'table' && (!template || owner !== cur() || owner?.rev !== revision ||
      visit !== editorState.historyVisit || readOnly)) return
  const transform = (lines: string[]) => template
    ? (lines.some(l => l.trim()) ? lines.join('\n') + '\n\n' : '') + template : rewrite(cmd, lines)
  clearSpan()
  if (sourceView) {
    const tab = tid()
    const pages = srcMode.pages
    if (pages?.page) {
      const page = pages.page
      const range = pages.selection()
      const raw = pages.clipped ? await pages.read(range.start, range.end) : page.raw
      if (pages.page !== page || tab !== tid()) return
      const base = pages.clipped ? range.start : page.origin
      const norm = raw.replace(/\r\n?/g,'\n')
      const span = sourceLineSpan(norm, pages.clipped ? 0 : srcMode.selectionStart, pages.clipped ? norm.length : srcMode.selectionEnd)
      const start = base + normToRaw(raw,span.start), end = base + normToRaw(raw,span.end)
      const text = transform(span.lines)
      const extent = (s:string) => page.crlf ? s.replace(/\n/g,'\r\n').length : s.length
      const first = template ? start + extent(text.slice(0, text.length-template.length+(tableCellStartAtIndex(template,0,0)??0))) : start
      return replaceSourceRange({start,end,direction:range.direction}, text,
        {start:first,end:template?first:start+extent(text),direction:range.direction})
    }
    const norm = srcMode.value
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    const span = sourceLineSpan(norm, a, b)
    const text = transform(span.lines)
    const start = normToRaw(sourceState.srcRaw, span.start)
    const end = normToRaw(sourceState.srcRaw, span.end)
    editorState.lastEdit = enqueueTabEdit(tab, async () => {
      const out = await invoke<EditOut>('edit', {
        tab,
        start,
        end,
        text: text.replace(/\n/g, eolOf(sourceState.srcRaw)),
      })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
      if (tab !== docState.curId || visit !== editorState.historyVisit || !editingSource()) return
      const at = span.start
      srcMode.focus({ preventScroll: true })
      if (template) {
        const first = at + text.length - template.length + (tableCellStartAtIndex(template, 0, 0) ?? 0)
        srcMode.setSelectionRange(first, first)
      } else srcMode.setSelectionRange(at, at + text.length)
    })
    return
  }
  const tab = tid()
  const index = editorState.activeBlock
  const caret = editorState.caretRaw
  if (template && (editorState.v.metaCount() === 0 || editorState.atDocumentEnd)) {
    const end = owner?.paragraphEnd
    const at = end?.offset ?? 0
    const text = ((end?.prefix ?? '') + template).replace(/\r?\n/g, end?.eol ?? '\n')
    editorState.lastEdit = enqueueTabEdit(tab, async () => {
      if (owner !== cur() || owner?.rev !== revision || readOnly) return
      const out = await invoke<EditOut>('edit', { tab, start:at, end:at, text })
      out.caret_u16 = tableCellStartAtIndex(out.caret_source, 0, 0) ?? out.caret_u16
      applyEdit(out, false, tab)
      await syncSourceView(tab)
      if (tab === docState.curId) proxy.ta.focus({preventScroll:true})
    })
    await editorState.lastEdit
    return
  }
  if (index < 0) return
  const curKind = blockMeta(tab, index)?.kind
  // 代码/HTML/公式块里改块类型会把围栏/代码行剥坏；正文类块才允许段落命令。
  if (curKind === KIND.CODE || curKind === KIND.HTML) {
    renderStats('代码块 / HTML 块里不能改块类型，请先切回正文')
    return
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const src =
      tab === docState.curId && !editorState.wholeDoc && index === editorState.activeBlock
        ? editorState.activeRaw
        : await invoke<string | null>('get_block_source', { tab, index })
    if (src === null) return
    if (src.trim().startsWith('$$') && src.trim().endsWith('$$')) {
      renderStats('公式块里不能改块类型，请直接编辑公式源码')
      return
    }
    const meta = blockMeta(tab, index)
    if (!meta) return
    // 前序输入刚落盘时 activeRaw/caretRaw 已更新；用队列执行时的活值，避免在旧偏移上改错行。
    const liveCaret =
      tab === docState.curId && index === editorState.activeBlock ? Math.min(editorState.caretRaw, src.length) : caret
    // 列表块只改光标所在的那一项（列表是容器，整块改会连别的项一起改）。
    const target = findTarget(src, liveCaret, meta.kind === KIND.LIST)
    if (!target) return
    const nextText = transform(target.lines)
    // 已经是目标类型（Ctrl+0 对普通段落 / 重复套同类型）时不要发空编辑：
    // 之前会压一层 no-op 撤销帧，Cmd+Z 第一次看起来没反应（F9）。
    if (nextText === target.lines.join('\n')) {
      if (tab === docState.curId) proxy.ta.focus({ preventScroll: true })
      return
    }
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start + target.start,
      end: meta.u16_start + target.end,
      text: nextText.replace(/\n/g, eolOf(src)),
    })
    if (cmd === 'table') out.caret_u16 = tableCellStartAtIndex(out.caret_source, 0, 0) ?? out.caret_u16
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId) proxy.ta.focus({ preventScroll: true })
  })
}
