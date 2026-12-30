import { selection, editorState } from './session'
import { blockMeta, sourceOf } from './block-source'
import { proxy } from './instance'
import { doUndo, doRedo } from './history'
import { readOnly } from './modes'
import { cur, docState, tid } from '../documents/session'
import { KIND } from '../virtual'
import { invoke } from './document-channel.ts'
import type { EditOut } from '../app/types'
import { exitWholeSelection } from './select-all'
import { copyMarkdown, copyRendered, cutSelection, replaceEditorText } from './clipboard'
import { selectedCells } from './table-input'
import { hasEditorSelection } from './focus'
import { surround } from '../writing'
import { smallSelection } from './selection-tools'
import { moveBlock } from './blocks'
import { isEnterKey } from '../ime'
import { afterGrapheme, deletionRange, selectionBreak } from '../editing'
import * as replacement from './replace-selection'
import { handleSlashKey, handleWikilinkKey } from './completion'
import { handleTableTab, handleListTab } from './tables'
import * as listInput from './list-input'
import { handleArrow } from './navigation'
import { isTable, isHtmlTable, tableDataIndex, tableIndexAt, htmlTableInfos } from '../markup-edit'
import { srcRange } from '../caret'
import { normToRaw, rawToNorm } from '../proxy'
import { tryListEnter } from '../list-enter'
import { setPendingFromCommit } from './composition'
import { queueTyping, typingState } from './typing'
import { joinInlineWidth } from '../inline-edit'

// 仅识别本次段尾 Enter 创建的占位，不把原稿中单独成段的零宽空格当成段界。
let emptyParagraph: { tab: string; block: number; edit: Promise<void> } | undefined

function selectedPlaceholder(): boolean {
  const { value, selectionStart, selectionEnd } = proxy.ta
  if (!emptyParagraph || emptyParagraph.edit !== editorState.lastEdit || emptyParagraph.tab !== tid()) return false
  if (selectionEnd !== value.length || selectionStart !== selectionEnd - 1 || value[selectionStart] !== '\u200b')
    return false
  // 回包前代理框还是拆段前的整块，回包后只剩新段。
  return value === '\u200b'
    ? emptyParagraph.block === editorState.activeBlock
    : emptyParagraph.block === editorState.activeBlock + 1 && value.endsWith('\n\n\u200b')
}

/**
 * 段首 Backspace / 段尾 Delete：删掉两段之间的空行分隔，把相邻普通段落并成一段。
 * 只处理相邻的普通段落（标题/列表/引用/代码等结构块首尾不猜语义，留给块命令或源码模式）。
 */
function tryBlockMerge(dir: -1 | 1): boolean {
  if (
    editorState.viewMode === 'source' ||
    readOnly ||
    editorState.wholeDoc ||
    editorState.activeBlock < 0 ||
    selection.spanSel
  )
    return false
  const tab = tid()
  const active = editorState.activeBlock
  const ta = proxy.ta
  const expected = ta.value
  const gap = editorState.atDocumentEnd && cur()?.paragraphEnd?.gap
  if (gap) {
    const next = blockMeta(tab, gap.index)
    const offsets = next?.blank_offsets
    if (!next || !offsets?.length) return false
    const i = offsets.length - 1 - gap.row
    const start = next.u16_start - offsets[i]
    const end = next.u16_start - (offsets[i - 1] ?? 0)
    replacement.queueCaretEdit(tab, async () => invoke<EditOut>('edit', { tab, start, end, text: '' }))
    return true
  }
  if (blockMeta(tab, active)?.kind !== KIND.PARAGRAPH) return false
  const pending = replacement.pendingCaret(tab)
  const empty = dir < 0 && ta.value === '\u200b' && selectedPlaceholder()
  if (!pending) {
    if (!empty && (ta.selectionStart !== ta.selectionEnd || ta.selectionStart !== (dir < 0 ? 0 : ta.value.length)))
      return false
    if (blockMeta(tab, active + dir)?.kind !== KIND.PARAGRAPH) return false
  }
  replacement.queueCaretEdit(tab, async previous => {
    const index = previous?.caret_block ?? active
    if (!previous && (pending || tid() !== tab || editorState.activeBlock !== index || editorState.activeNorm !== expected))
      return
    const curMeta = blockMeta(tab, index)
    if (curMeta?.kind !== KIND.PARAGRAPH) return
    // 连按时上一笔可能已把段界变成段内光标，此时只删接缝旁的一个字素。
    if (previous) {
      const src = previous.caret_source
      const at = afterGrapheme(src, previous.caret_u16)
      const range = deletionRange(src, at, at, dir)
      if (range.start < range.end) {
        const start = curMeta.u16_start + range.start
        return invoke<EditOut>('edit', { tab, start, end: curMeta.u16_start + range.end, text: '' })
      }
    }
    const other = index + dir
    const otherMeta = blockMeta(tab, other)
    if (otherMeta?.kind !== KIND.PARAGRAPH) return
    const right = dir < 0 ? curMeta : otherMeta
    const gapSize = right.blank_offsets?.[0]
    if (gapSize) {
      const end = right.u16_start
      return invoke<EditOut>('edit', { tab, start: end - gapSize, end, text: '' })
    }
    const left = await sourceOf(Math.min(index, other), tab)
    if (left == null) return
    const start = (dir < 0 ? otherMeta : curMeta).u16_start + left.length
    const end = (dir < 0 ? curMeta : otherMeta).u16_start + (empty ? 1 : 0)
    if (end <= start) return
    // 回车曾把一处样式分成两段；退格或向前删除不能留下四个相邻的星号。
    const rightText = !empty && /[*_~=]$/.test(left) ? await sourceOf(Math.max(index, other), tab) : null
    const width = rightText ? joinInlineWidth(left, rightText) : 0
    return invoke<EditOut>('edit', { tab, start: start - width, end: end + width, text: '' })
  })
  return true
}

/** 正文内按字素删除。直接使用代理框的最新值，保留在途输入和重复字符的实际落点。 */
function deleteInParagraph(dir: -1 | 1): boolean {
  if (editorState.wholeDoc || editorState.viewMode === 'source' ||
      blockMeta(docState.curId, editorState.activeBlock)?.kind !== KIND.PARAGRAPH) return false
  const { value, selectionStart, selectionEnd } = proxy.ta
  let { start, end } = deletionRange(value, selectionStart, selectionEnd, dir)
  // Shift+Enter 产生的反斜杠和换行是一处可见段内换行，退格不能留下半个标记。
  if (selectionStart === selectionEnd) {
    const at = dir < 0 ? selectionStart - 2 : selectionStart
    if (at >= 0 && value.slice(at, at + 2) === '\\\n') {
      let first = at
      while (first > 0 && value[first - 1] === '\\') first--
      if ((at - first) % 2 === 0) { start = at; end = at + 2 }
    }
  }
  // Enter 已在代理框拆段，但块表尚未返回。两次换行构成一个段界。
  if (value !== editorState.activeNorm) {
    if (dir < 0 && end >= 3 && selectedPlaceholder()) start = end - 3
    else if (selectionStart === selectionEnd) {
      if (dir < 0 && end >= 2 && value.slice(end - 2, end) === '\n\n') start = end - 2
      if (dir > 0 && value.slice(start, start + 2) === '\n\n') end = start + 2
    }
  }
  if (start === end) return false
  const next = value.slice(0, start) + value.slice(end)
  proxy.setValue(next, afterGrapheme(next, start))
  setPendingFromCommit(next)
  queueTyping(next, performance.now(), selectionStart === selectionEnd ? 'input' : 'selection', start)
  return true
}

function deleteSelectionOrText(dir: -1 | 1): boolean {
  if (selection.spanSel) {
    void replacement.replaceSpan('')
    return true
  }
  return deleteInParagraph(dir)
}

export function handleDelete(dir: -1 | 1): boolean {
  if (readOnly || proxy.ime.isComposing || editorState.viewMode === 'source') return false
  return tryBlockMerge(dir) || deleteSelectionOrText(dir)
}

export function onKey(e: KeyboardEvent): boolean {
  editorState.lastKeyDown = performance.now()
  // 组字期间按键交还输入法/原生 textarea：Cmd+Z/Cmd+B/Tab 若在这里改文档会与未提交预编辑
  // 互相踩（提交后旧文字复活/格式丢失，F6）。
  if (proxy.ime.isComposing) return false
  const mod = e.ctrlKey || e.metaKey
  // 部分输入法首键早于 compositionstart。不要提前用拼音首字替换选区。
  // Enter 仍只按真实组字状态判断，避免 WebKit 的 229 误报吞换行。
  if (!mod && !e.altKey && !isEnterKey(e) && (e.isComposing || e.keyCode === 229) &&
      (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete')) return false
  if (editorState.wholeDoc && !mod && !e.altKey && e.key === 'Tab') {
    // 空白稿刚用斜杠建表时，第一个输入回包之前仍标为全文输入。
    if (!editorState.v.metaCount() && isTable(proxy.ta.value) && handleTableTab(e.shiftKey)) return true
    // 全选态 Tab 不得把焦点抛到工具栏而把整个选区带/wholeDoc 卡住（F8）：先退出整篇选择。
    e.preventDefault()
    void exitWholeSelection('viewport')
    return true
  }
  if (
    editorState.wholeDoc &&
    !mod &&
    !e.altKey &&
    (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown')
  ) {
    // Home/End/PageUp/PageDown 同方向键：退出全选并落文首/文末（否则 proxy 只把选区缩成 0 点，
    // wholeDoc/选区带仍在，下一键把整篇标题插坏 F8）。
    e.preventDefault()
    void exitWholeSelection(e.key === 'End' || e.key === 'PageDown' ? 'end' : 'start')
    return true
  }
  if (!mod && !e.altKey && e.key === 'Escape' && editorState.wholeDoc) {
    e.preventDefault()
    void exitWholeSelection()
    return true
  }
  // 全选态按方向键：直接收起整篇选区，把光标落到文首/文末并显示常规光标。
  if (
    editorState.wholeDoc &&
    !mod &&
    !e.altKey &&
    (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
  ) {
    e.preventDefault()
    void exitWholeSelection(e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 'start' : 'end')
    return true
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'c') {
    if (e.shiftKey) void copyMarkdown()
    else void copyRendered()
    return true
  }
  if (readOnly && !e.key.startsWith('Arrow')) return false
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'x' && (hasEditorSelection() || selectedCells())) {
    void cutSelection()
    return true
  }
  if (!mod && !e.altKey && e.key.length === 1 && hasEditorSelection()) {
    const wrapped = surround(e.key, smallSelection() ?? '')
    if (wrapped) {
      void replaceEditorText(wrapped)
      return true
    }
  }
  if (
    e.altKey &&
    !mod &&
    !e.shiftKey &&
    !editorState.wholeDoc &&
    editorState.activeBlock >= 0 &&
    !hasEditorSelection() &&
    (e.key === 'ArrowUp' || e.key === 'ArrowDown')
  ) {
    const to = editorState.activeBlock + (e.key === 'ArrowUp' ? -1 : 1)
    if (to >= 0 && to < editorState.v.metaCount()) void moveBlock(editorState.activeBlock, to)
    return true
  }
  // 普通段落边界：段首 Backspace / 段尾 Delete 删除段间空行并合并（否则 textarea 单块边界按键无反应）。
  if (!mod && !e.altKey && e.key === 'Backspace' && tryBlockMerge(-1)) return true
  if (!mod && !e.altKey && e.key === 'Delete' && tryBlockMerge(1)) return true
  if (!mod && !e.altKey && (e.key === 'Backspace' || e.key === 'Delete'))
    return deleteSelectionOrText(e.key === 'Backspace' ? -1 : 1)
  if (selection.spanSel && !mod && !e.altKey && e.key.length === 1 && !isEnterKey(e)) {
    void replacement.replaceSpan(e.key, 'input')
    return true
  }
  // 补全菜单（/ 与 [[）要先于 Enter 拆段处理：否则 Enter 永远选不中候选项。
  if (!selection.spanSel && !mod && !e.altKey && handleSlashKey(e)) return true
  if (!selection.spanSel && !mod && !e.altKey && handleWikilinkKey(e)) return true
  // Enter：非组字。组字 Enter 由 ImeGuard preventDefault（选词，不换行）。
  // 用 isEnterKey（看 code）——WebKit+IME 下 e.key 常不是 'Enter'。
  if (isEnterKey(e) && !mod && !e.altKey && !proxy.ime.isComposing) {
    if (handleEnter(e.shiftKey)) return true
  }
  if (!mod && !e.altKey && e.key === 'Tab' && handleTableTab(e.shiftKey)) return true
  if (!mod && !e.altKey && e.key === 'Tab' && handleListTab(e.shiftKey, listInput.indentActiveList)) return true
  if (
    !mod &&
    !e.altKey &&
    editorState.viewMode !== 'source' &&
    !editorState.wholeDoc &&
    editorState.activeBlock >= 0 &&
    !proxy.ime.isComposing &&
    (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
  ) {
    // 原生选区的 start/end 总是升序。跨段前保留固定端，让导航从活动端继续。
    const ta = proxy.ta
    if (e.shiftKey && !selection.spanSel && ta.selectionStart !== ta.selectionEnd && ta.value === editorState.activeNorm) {
      const backward = ta.selectionDirection === 'backward'
      const anchor = backward ? ta.selectionEnd : ta.selectionStart
      const focus = backward ? ta.selectionStart : ta.selectionEnd
      if ((e.key === 'ArrowLeft' && focus !== 0) || (e.key === 'ArrowRight' && focus !== ta.value.length)) return false
      const block = editorState.activeBlock
      if ((e.key === 'ArrowLeft' && block === 0) ||
          (e.key === 'ArrowRight' && block + 1 >= editorState.v.metaCount())) return false
      const aRaw = normToRaw(editorState.activeRaw, anchor)
      const fRaw = normToRaw(editorState.activeRaw, focus)
      selection.spanSel = { aBlock: block, aRaw, fBlock: block, fRaw }
      editorState.caretRaw = fRaw
      ta.setSelectionRange(focus, focus)
    }
    if (handleArrow(e)) return true
  }
  if (!mod) return false
  const k = e.key.toLowerCase()
  if (k === 'z') {
    if (e.shiftKey) void doRedo()
    else void doUndo()
    return true
  }
  if (k === 'y') {
    void doRedo()
    return true
  }
  return false
}

/**
 * Enter 换行（keydown / beforeinput 共用）。
 * 列表续写优先；否则段落拆段 `\n\n`；Shift → 硬换行 `\\\n`。
 * 代码/表等块返回 false，交给 textarea 默认软换行。
 */
export function handleEnter(shift: boolean): boolean {
  if (editorState.viewMode === 'source' || readOnly) return false
  if (proxy.ime.isComposing) return false
  if (selection.spanSel) {
    const kind = blockMeta(docState.curId, editorState.activeBlock)?.kind
    const verbatim = kind === KIND.CODE || kind === KIND.HTML || kind === KIND.LIST
    void replacement.replaceSpan(selectionBreak(shift, kind === KIND.TABLE, verbatim))
    return true
  }
  let handled = false
  // 点文末后立即输入并换行时，上一块可能仍是表格、列表或代码。
  if (typingState.inputRun?.newParagraph) return shift ? applyHardBreakEnter() : applyParagraphEnter()
  if (applyTableEnter()) return true
  if (!editorState.wholeDoc && editorState.activeBlock >= 0 && applyListEnter(shift)) handled = true
  else if (shift) handled = applyHardBreakEnter()
  else handled = applyParagraphEnter()
  return handled
}

/**
 * 表格单元格内 Enter：插入 `<br>`，避免把表格行拆成残行/整表降级为段落。
 * 容器（引用/列表）内表、多/嵌套 HTML 表同样：只要光标在格内就插 `<br>`；
 * 在表格结构行（分隔行/标签/前缀）上吞掉 Enter；表外文本交回列表续写/段落逻辑。
 */
function applyTableEnter(): boolean {
  if (editorState.viewMode === 'source' || readOnly || editorState.wholeDoc || editorState.activeBlock < 0) return false
  const src = proxy.ta.value
  const md = isTable(src)
  const html = !md && isHtmlTable(src)
  if (!md && !html) return false
  const at = proxy.ta.selectionStart ?? 0
  const insideCell = tableDataIndex(src, at) >= 0
  let insideTable = insideCell
  if (!insideTable) {
    if (md) {
      insideTable =
        tableIndexAt(src, at) >= 0 ||
        blockMeta(docState.curId, editorState.activeBlock)?.kind === KIND.TABLE
    } else {
      insideTable = htmlTableInfos(src).some((t) => at >= t.openStart && at <= t.closeEnd)
    }
  }
  if (!insideCell) return insideTable
  const selStart = proxy.ta.selectionStart ?? 0
  const selEnd = proxy.ta.selectionEnd ?? selStart
  const value = proxy.ta.value.slice(0, selStart) + '<br>' + proxy.ta.value.slice(selEnd)
  return commitBlockValue(value, selStart + 4)
}

/** 列表项内 Enter → 同级续写或空项退出；成功则已提交编辑。 */
function applyListEnter(shift: boolean): boolean {
  const kind = blockMeta(tid(), editorState.activeBlock)?.kind
  if (kind !== KIND.LIST && kind !== KIND.QUOTE) return false
  const caret = proxy.ta.selectionStart ?? 0
  if (proxy.ta.selectionEnd !== caret) return false
  const fix = tryListEnter(proxy.ta.value, caret, shift)
  if (!fix) return false
  if (fix.value[fix.sel - 1] === '\u200b') return commitBlockValue(fix.value, fix.sel, true)
  // 空项升一级和相邻项前缀相同时，最短差分可能落在标记中间。明确传入正文落点。
  proxy.setValue(fix.value, fix.sel)
  queueTyping(fix.value, performance.now(), 'paragraph', fix.sel)
  return true
}

/** 代码/表/原样 HTML/列表块不走段落拆段，交给 textarea 默认 `\n`。 */
function enterKeepsSoftNewline(): boolean {
  if (typingState.inputRun?.newParagraph || editorState.wholeDoc || editorState.activeBlock < 0) return false
  const meta = blockMeta(docState.curId, editorState.activeBlock)
  if (!meta) return false
  return meta.kind === KIND.CODE || meta.kind === KIND.LIST || meta.kind === KIND.TABLE || meta.kind === KIND.HTML
}

/** 代理框写值并入队编辑（段落 Enter / 硬换行 / 列表续写共用）。 */
function commitBlockValue(value: string, sel: number, pending = false): boolean {
  proxy.setValue(value, sel)
  if (pending) setPendingFromCommit(value)
  // 不等 Rust 返回，紧跟 Enter 的第一个字就能替换空段占位。
  if (pending && value[sel - 1] === '\u200b') proxy.ta.setSelectionRange(sel - 1, sel)
  queueTyping(value, performance.now(), value[sel - 1] === '\u200b' ? 'placeholder' : 'input')
  return true
}

/** 段落/标题等 Enter → 插入空行拆成新段（所见即所得换行）。 */
function applyParagraphEnter(): boolean {
  if (enterKeepsSoftNewline()) return false
  let caret = proxy.ta.selectionStart ?? 0
  let end = proxy.ta.selectionEnd ?? caret
  const norm = proxy.ta.value
  // 在渲染后的粗体末尾回车，分隔符应落在闭合标记之外。段中换段时两边各自闭合。
  if (caret === end && !editorState.wholeDoc && editorState.activeNorm === norm) {
    const block = editorState.v.nodeAt(editorState.activeBlock)
    const markers = block?.querySelectorAll('strong[data-src],em[data-src],del[data-src]')
    let close = '', open = ''
    for (const el of Array.from(markers ?? []).reverse()) {
      const r = srcRange(el)
      if (!r) continue
      const a = rawToNorm(editorState.activeRaw, r.s)
      const b = rawToNorm(editorState.activeRaw, r.e)
      const size = el.tagName === 'EM' ? 1 : 2
      const mark = norm.slice(a, a + size)
      if (!/^(\*{1,2}|_{1,2}|~~)$/.test(mark) || mark !== norm.slice(b - size, b) ||
          caret < a + size || caret > b - size) continue
      if (caret === b - size) caret = end = b
      else if (caret > a + size) {
        close += mark
        open = mark + open
      }
    }
    if (close) {
      const left = norm.slice(0, caret) + close + '\n\n' + open
      return commitBlockValue(left + norm.slice(end), left.length, true)
    }
  }
  const after = norm.slice(end)
  // 光标后只剩空白时也要 ZWSP 占住新段（`hello|   ` → 否则 `\n\n   ` 仍是 1 块）。
  // 空白留在旧段末尾，避免丢字符，也避免 ZWSP 块变成 `\u{200b}   ` 刮不掉。
  const onlyWs = after.trim() === ''
  const br = onlyWs ? '\n\n\u200b' : '\n\n'
  const value = onlyWs ? norm.slice(0, caret) + after + br : norm.slice(0, caret) + br + after
  const sel = onlyWs ? caret + after.length + br.length : caret + br.length
  const block = editorState.activeBlock
  const committed = commitBlockValue(value, sel, true)
  if (onlyWs && editorState.lastEdit && block >= 0) {
    emptyParagraph = { tab: tid(), block: block + 1, edit: editorState.lastEdit }
  }
  return committed
}

/** Shift+Enter → CommonMark 硬换行（渲染为 <br>）。 */
function applyHardBreakEnter(): boolean {
  if (enterKeepsSoftNewline()) return false
  const caret = proxy.ta.selectionStart ?? 0
  const end = proxy.ta.selectionEnd ?? caret
  const norm = proxy.ta.value
  const value = norm.slice(0, caret) + '\\\n' + norm.slice(end)
  return commitBlockValue(value, caret + 2)
}
