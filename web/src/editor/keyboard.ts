import { selection, editorState, enqueueTabEdit } from './session'
import { blockMeta, sourceOf } from './block-source'
import { proxy } from './instance'
import { doUndo, doRedo } from './history'
import { readOnly } from './modes'
import { docState, tid } from '../documents/session'
import { KIND } from '../virtual'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'
import { exitWholeSelection } from './select-all'
import { copyMarkdown, copyRendered, cutSelection, replaceEditorText } from './clipboard'
import { hasEditorSelection } from './focus'
import { surround } from '../writing'
import { smallSelection } from './selection-tools'
import { moveBlock } from './blocks'
import { isEnterKey } from '../ime'
import { selectionBreak } from '../editing'
import { replaceSpan } from './replace-selection'
import { handleSlashKey, handleWikilinkKey } from './completion'
import { handleTableTab, handleListTab } from './tables'
import { handleArrow } from './navigation'
import { isTable, isHtmlTable, tableDataIndex, tableIndexAt, htmlTableInfos } from '../markup-edit'
import { normToRaw } from '../proxy'
import { tryListEnter } from '../list-enter'
import { setPendingFromCommit } from './composition'
import { queueTyping } from './typing'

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
  const index = editorState.activeBlock
  const other = index + dir
  if (other < 0 || other >= editorState.v.metaCount()) return false
  if (
    blockMeta(docState.curId, index)?.kind !== KIND.PARAGRAPH ||
    blockMeta(docState.curId, other)?.kind !== KIND.PARAGRAPH
  )
    return false
  const pos = proxy.ta.selectionStart ?? 0
  if (pos !== (proxy.ta.selectionEnd ?? pos)) return false
  if (dir < 0 ? pos !== 0 : pos !== proxy.ta.value.length) return false
  const tab = tid()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (tid() !== tab || editorState.activeBlock !== index) return
    const curMeta = blockMeta(tab, index)
    const otherMeta = blockMeta(tab, other)
    if (!curMeta || !otherMeta) return
    if (curMeta.kind !== KIND.PARAGRAPH || otherMeta.kind !== KIND.PARAGRAPH) return
    const curSrc = await sourceOf(index, tab)
    if (curSrc == null) return
    let delStart: number
    if (dir < 0) {
      const otherSrc = await sourceOf(other, tab)
      if (otherSrc == null) return
      delStart = otherMeta.u16_start + otherSrc.length
    } else {
      delStart = curMeta.u16_start + curSrc.length
    }
    const delEnd = dir < 0 ? curMeta.u16_start : otherMeta.u16_start
    if (delEnd <= delStart) return
    const out = await invoke<EditOut>('edit', { tab, start: delStart, end: delEnd, text: '' })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  return true
}

export function onKey(e: KeyboardEvent): boolean {
  editorState.lastKeyDown = performance.now()
  // 组字期间按键交还输入法/原生 textarea：Cmd+Z/Cmd+B/Tab 若在这里改文档会与未提交预编辑
  // 互相踩（提交后旧文字复活/格式丢失，F6）。
  if (proxy.ime.isComposing) return false
  const mod = e.ctrlKey || e.metaKey
  if (editorState.wholeDoc && !mod && !e.altKey && e.key === 'Tab') {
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
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'x' && hasEditorSelection()) {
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
  if (
    selection.spanSel &&
    !mod &&
    !e.altKey &&
    (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || isEnterKey(e))
  ) {
    const kind = blockMeta(docState.curId, editorState.activeBlock)?.kind
    const text = isEnterKey(e)
      ? selectionBreak(e.shiftKey, kind === KIND.TABLE, kind === KIND.CODE || kind === KIND.HTML || kind === KIND.LIST)
      : e.key.length === 1
        ? e.key
        : ''
    void replaceSpan(text)
    return true
  }
  // 补全菜单（/ 与 [[）要先于 Enter 拆段处理：否则 Enter 永远选不中候选项。
  if (!mod && !e.altKey && handleSlashKey(e)) return true
  if (!mod && !e.altKey && handleWikilinkKey(e)) return true
  // Enter：非组字。组字 Enter 由 ImeGuard preventDefault（选词，不换行）。
  // 用 isEnterKey（看 code）——WebKit+IME 下 e.key 常不是 'Enter'。
  if (isEnterKey(e) && !mod && !e.altKey && !proxy.ime.isComposing) {
    if (handleEnter(e.shiftKey)) return true
  }
  if (!mod && !e.altKey && e.key === 'Tab' && handleTableTab(e.shiftKey)) return true
  if (!mod && !e.altKey && e.key === 'Tab' && handleListTab(e.shiftKey)) return true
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
  let handled = false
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
  const md = isTable(editorState.activeRaw)
  const html = !md && isHtmlTable(editorState.activeRaw)
  if (!md && !html) return false
  const startRaw = normToRaw(editorState.activeRaw, proxy.ta.selectionStart ?? 0)
  const at = Math.min(startRaw, editorState.activeRaw.length)
  const insideCell = tableDataIndex(editorState.activeRaw, at) >= 0
  let insideTable = insideCell
  if (!insideTable) {
    if (md) {
      insideTable =
        tableIndexAt(editorState.activeRaw, at) >= 0 ||
        blockMeta(docState.curId, editorState.activeBlock)?.kind === KIND.TABLE
    } else {
      insideTable = htmlTableInfos(editorState.activeRaw).some((t) => at >= t.openStart && at <= t.closeEnd)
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
  return commitBlockValue(fix.value, fix.sel, fix.value[fix.sel - 1] === '\u200b')
}

/** 代码/表/原样 HTML/列表块不走段落拆段，交给 textarea 默认 `\n`。 */
function enterKeepsSoftNewline(): boolean {
  if (editorState.wholeDoc || editorState.activeBlock < 0) return false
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
  const caret = proxy.ta.selectionStart ?? 0
  const end = proxy.ta.selectionEnd ?? caret
  const norm = proxy.ta.value
  const after = norm.slice(end)
  // 光标后只剩空白时也要 ZWSP 占住新段（`hello|   ` → 否则 `\n\n   ` 仍是 1 块）。
  // 空白留在旧段末尾，避免丢字符，也避免 ZWSP 块变成 `\u{200b}   ` 刮不掉。
  const onlyWs = after.trim() === ''
  const br = onlyWs ? '\n\n\u200b' : '\n\n'
  const value = onlyWs ? norm.slice(0, caret) + after + br : norm.slice(0, caret) + br + after
  const sel = onlyWs ? caret + after.length + br.length : caret + br.length
  return commitBlockValue(value, sel, true)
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
