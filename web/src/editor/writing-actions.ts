import { srcModeOn, editorState, enqueueTabEdit, editTail, selection } from './session'
import { sourceOf, blockMeta, eolOf } from './block-source'
import { proxy } from './instance'
import { type TextChange, combineChanges } from '../writing'
import { type TidyLine, type TidyRange, tidyLines, offsetAfterTidy } from '../writing-tidy'
import { showTidyPreview } from '../writing-tidy-preview'
import { cur, tid, docState } from '../documents/session'
import { readOnly } from './modes'
import { editingSource, modalLayerOpen } from './focus'
import { srcMode } from '../app/dom'
import { invoke } from '@tauri-apps/api/core'
import { clearSpan, syncWholeSelection } from './selection'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView, setViewMode, sourceState } from './source'
import { renderStats, reportFailure, updateDocInfo } from '../app/status'
import { KIND } from '../virtual'
import { activateBlock } from './activation'
import { normToRaw, rawToNorm } from '../proxy'
import { readingDefaults, applyReading, rememberReading } from '../settings/reading'

/** 文档级命令一次提交，保留已存在的 CRLF 和撤销边界。 */
async function writingEdit(plan: (raw: string) => (TextChange & { placeholder?: boolean }) | null, label: string) {
  const t = cur()
  if (!t || readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  const tab = t.id
  const wasSource = editingSource()
  const original = wasSource && srcMode.pages?.active ? srcMode.pages.selection().start : undefined
  const at = wasSource ? srcMode.selectionStart : 0
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const raw = await invoke<string>('get_document_text', { tab })
    if (cur() !== t || readOnly) return
    const change = plan(raw)
    if (!change) return
    clearSpan()
    const out = await invoke<EditOut>('edit', { tab, ...change })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (cur() !== t) return
    if (wasSource && srcModeOn) {
      srcMode.focus()
      if (original !== undefined && srcMode.pages?.active) await srcMode.pages.select(original)
      else {
        const pos = Math.min(at, srcMode.value.length)
        srcMode.setSelectionRange(pos, pos)
      }
    } else proxy.ta.focus({ preventScroll: true })
    renderStats(label + ' · 可撤销')
  })
  try {
    await editorState.lastEdit
    return true
  } catch (e) {
    reportFailure(label + '失败 · ' + String(e))
  }
}

// 源码框使用规范化的全文偏移，正文代理只持有活动块，跨块拖选已经是原始偏移。
function tidyPosition(raw: string, source: boolean) {
  const ta = source ? srcMode : proxy.ta
  const span = !source && selection.spanSel
  if (span) {
    const a = editorState.v.metaAt(span.aBlock)
    const f = editorState.v.metaAt(span.fBlock)
    if (!a || !f) return null
    return { anchor: a.u16_start + span.aRaw, focus: f.u16_start + span.fRaw }
  }
  if (source && srcMode.pages?.active) {
    const r = srcMode.pages.selection()
    return r.direction === 'backward' ? {anchor:r.end,focus:r.start} : {anchor:r.start,focus:r.end}
  }
  const whole = source || editorState.wholeDoc || (editorState.activeBlock < 0 && editorState.activeRaw === raw)
  const base = whole ? 0 : editorState.atDocumentEnd ? (cur()?.paragraphEnd?.offset ?? raw.length) : editorState.v.metaAt(editorState.activeBlock)?.u16_start
  if (base === undefined) return ta.selectionStart === ta.selectionEnd ? { anchor: 0, focus: 0 } : null
  if (!source && editorState.wholeDoc && ta.selectionStart !== ta.selectionEnd) {
    return ta.selectionDirection === 'backward' ? { anchor: raw.length, focus: 0 } : { anchor: 0, focus: raw.length }
  }
  const text = whole ? raw : editorState.activeRaw
  if (source ? sourceState.srcRaw !== raw : !raw.startsWith(text, base)) return null
  const left = base + normToRaw(text, ta.selectionStart)
  const right = base + normToRaw(text, ta.selectionEnd)
  return ta.selectionDirection === 'backward' ? { anchor: right, focus: left } : { anchor: left, focus: right }
}

export async function tidyDocument() {
  const t = cur()
  if (!t || modalLayerOpen()) return
  const tab = t.id
  const visit = editorState.historyVisit
  const view = editorState.viewMode
  const source = editingSource() || (view === 'split' && editorState.splitLastSource)
  const available = () =>
    cur() === t && editorState.historyVisit === visit && editorState.viewMode === view &&
    !readOnly && !editorState.srcComposing && !proxy.ime.isComposing
  if (!available()) return
  try {
    await editTail.get(tab)
    if (!available() || editTail.has(tab)) return
    const rev = t.rev
    const raw = await invoke<string>('get_document_text', { tab })
    if (!available() || t.rev !== rev || editTail.has(tab) || modalLayerOpen()) return
    const position = tidyPosition(raw, source)
    if (!position) return renderStats('选区已变化，请重新预览')
    const { anchor, focus } = position
    const range = anchor === focus ? null : { start: Math.min(anchor, focus), end: Math.max(anchor, focus) }
    const whole = !source && editorState.wholeDoc
    const lines: TidyLine[] = []
    let block: TidyRange | null = null
    let index = -1
    // 增量编辑只平移后续块的 UTF-16 起点。预览行号按本次快照计算。
    let firstLine = 1
    let nextLF = raw.indexOf('\n')
    for (let i = 0; i < editorState.v.metaCount(); i++) {
      const m = editorState.v.metaAt(i)!
      const start = m.u16_start
      const end = editorState.v.metaAt(i + 1)?.u16_start ?? raw.length
      if (focus >= start && (focus < end || (focus === raw.length && end === focus))) {
        block = { start, end }
        index = i
      }
      if (m.front_matter || (m.kind > KIND.H4 && m.kind !== KIND.QUOTE && m.kind !== KIND.LIST)) continue
      while (nextLF !== -1 && nextLF < start) {
        firstLine++
        nextLF = raw.indexOf('\n', nextLF + 1)
      }
      for (const line of tidyLines(raw.slice(start, end), start, firstLine)) lines.push(line)
    }
    if (!lines.length) return renderStats('没有需要整理的中文正文')

    let caret = -1
    await showTidyPreview(raw, lines, range, whole ? null : block, async changes => {
      const change = combineChanges(raw, changes)
      if (!change) return
      const expired = '文稿或编辑状态已变化，请重新预览'
      if (!available() || rev !== t.rev || editTail.has(tab)) throw Error(expired)
      editorState.lastEdit = enqueueTabEdit(tab, async () => {
        const latest = await invoke<string>('get_document_text', { tab })
        if (!available() || rev !== t.rev || latest !== raw) throw Error(expired)
        // 预览中的所有勾选项共享一个撤销边界，和前后连续输入分开。
        const out = await invoke<EditOut>('edit', { tab, ...change, merge: false })
        if (cur() === t) clearSpan()
        applyEdit(out, false, tab)
        await syncSourceView(tab)
        caret = offsetAfterTidy(focus, changes)
      })
      await editorState.lastEdit
    })
    if (!available() || editTail.has(tab)) return
    if (caret < 0) {
      if (rev !== t.rev) return
      // 对话框获得焦点时，通用 focusin 处理会退出整篇选中态。
      if (whole) {
        t.whole = editorState.wholeDoc = true
        syncWholeSelection()
      }
      const ta = source ? srcMode : proxy.ta
      ta.focus({ preventScroll: true })
      return
    }
    if (t.rev !== rev + 1) return
    renderStats('中文排版已整理 · 可一次撤销')
    if (source) {
      if (srcMode.pages?.active) {
        await srcMode.pages.select(caret)
        srcMode.focus({ preventScroll:true })
        return
      }
      const pos = rawToNorm(sourceState.srcRaw, caret)
      srcMode.focus({ preventScroll: true })
      srcMode.setSelectionRange(pos, pos)
      return
    }
    const start = editorState.v.metaAt(index)?.u16_start
    if (start === undefined) return
    const src = await sourceOf(index, tab)
    if (!available() || t.rev !== rev + 1 || src === null || editTail.has(tab)) return
    await editorState.v.ensureBlockVisible(index)
    if (available() && t.rev === rev + 1 && !editTail.has(tab)) {
      await activateBlock(index, src, Math.max(0, Math.min(src.length, caret - start)))
    }
  } catch (e) {
    reportFailure('中文排版整理失败 · ' + String(e))
  }
}

export function insertDiagram(text: string) {
  // 追加到当前块后，避免把列表、表格或代码块从中间拆开。
  const index = editingSource() ? -1 : editorState.activeBlock
  const sourcePoint = srcMode.pages?.active ? srcMode.pages.selection().start : undefined
  const sourceAt = srcMode.selectionStart
  const tab = tid()
  let inserted = -1
  return writingEdit((raw) => {
    let at = index
    if (index < 0) {
      const pos = sourcePoint ?? normToRaw(raw, sourceAt)
      while (at + 1 < editorState.v.metaCount() && editorState.v.metaAt(at + 1)!.u16_start <= pos) at++
    }
    if (at >= 0 && editorState.v.metaAt(at)?.kind === KIND.CODE && !editorState.v.metaAt(at + 1)) {
      const last = raw.slice(editorState.v.metaAt(at)!.u16_start).trimEnd()
      const fence = /^\s*(`{3,}|~{3,})/.exec(last)?.[1]
      const closing = /^ {0,3}(`{3,}|~{3,})$/.exec(last.split('\n').at(-1) ?? '')?.[1]
      if (fence && (!last.includes('\n') || !closing?.startsWith(fence))) {
        renderStats('请先闭合当前代码围栏')
        return null
      }
    }
    const start = editorState.v.metaAt(at + 1)?.u16_start ?? raw.length
    const prefix = start && !/\n\s*\n$/.test(raw.slice(0, start)) ? '\n\n' : ''
    inserted = start + prefix.replace(/\n/g, eolOf(raw)).length
    // 与段尾 Enter 共用可清理的空段，插图和落点只占一次撤销。
    const placeholder = start === raw.length && !srcModeOn
    const suffix = placeholder ? '\n\n\u200b' : '\n\n'
    return { start, end: start, text: (prefix + text + suffix).replace(/\n/g, eolOf(raw)), placeholder }
  }, '已插入图表').then(async ok => {
    if (!ok || inserted < 0 || tab !== docState.curId || editTail.has(tab)) return
    if (srcModeOn && srcMode.pages?.active) {
      await selectDiagramLine(inserted, 1)
    } else if (srcModeOn) {
      const at = rawToNorm(sourceState.srcRaw, inserted)
      const line = sourceState.srcNorm.indexOf('\n', at)
      revealSourceOffset(line < 0 ? at : line + 1)
    }
    if (editorState.viewMode === 'source') return
    let lo = 0, hi = editorState.v.metaCount()
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (editorState.v.metaAt(mid)!.u16_start < inserted) lo = mid + 1
      else hi = mid
    }
    if (editorState.v.metaAt(lo)?.u16_start === inserted) await editorState.v.ensureBlockVisible(lo)
  })
}

// 指针点图表时直接打开对应的源码位置，保留右侧实时渲染和原有撤销历史。
export async function editDiagram(index: number) {
  const tab = tid()
  if (readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  await editTail.get(tab)
  if (tab !== docState.curId) return
  const errorLine = Number(editorState.v.nodeAt(index)?.querySelector<HTMLElement>('.md-mermaid-error')?.dataset.errorLine) || 1
  const start = blockMeta(tab, index)?.u16_start
  if (start === undefined) return
  if (editorState.viewMode !== 'split') await setViewMode('split')
  if (tab !== docState.curId || editorState.viewMode !== 'split') return
  if (srcMode.pages?.active) {
    await selectDiagramLine(start, errorLine)
    renderStats('左侧修改图表源码，右侧实时预览')
    return
  }
  const at = rawToNorm(sourceState.srcRaw, start)
  const line = sourceState.srcNorm.indexOf('\n', at)
  let pos = line >= 0 ? line + 1 : at
  for (let n = 1; n < errorLine; n++) {
    const next = sourceState.srcNorm.indexOf('\n', pos)
    if (next < 0) break
    pos = next + 1
  }
  revealSourceOffset(pos)
  renderStats('左侧修改图表源码，右侧实时预览')
}

export function revealSourceOffset(pos: number) {
  srcMode.focus({ preventScroll: true })
  // 不折行时只数换行，避免为末尾的插入点再排版一整篇隐藏的前缀。
  const style = getComputedStyle(srcMode)
  if (style.whiteSpace === 'pre' && parseFloat(style.lineHeight) > 0) {
    const text = srcMode.value
    let row = 0
    for (let n = text.indexOf('\n'); n >= 0 && n < pos; n = text.indexOf('\n', n + 1)) row++
    srcMode.setSelectionRange(pos, pos)
    srcMode.scrollTop = Math.max(0, row * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) - srcMode.clientHeight * .36)
    return
  }
  // 折行时需要实际测量。
  const probe = document.createElement('div')
  const css = getComputedStyle(srcMode)
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;'
  for (const key of ['font', 'line-height', 'tab-size', 'letter-spacing', 'padding', 'word-break']) {
    probe.style.setProperty(key, css.getPropertyValue(key))
  }
  probe.style.width = srcMode.clientWidth + 'px'
  probe.textContent = srcMode.value.slice(0, pos)
  const end = document.createElement('span')
  end.textContent = '\u200b'
  probe.append(end)
  document.body.append(probe)
  srcMode.setSelectionRange(pos, pos)
  srcMode.scrollTop = Math.max(0, end.offsetTop - srcMode.clientHeight * 0.36)
  probe.remove()
}

export function changeTextSize(delta: number) {
  const t = cur()
  if (!t) return
  const size = delta ? Math.max(12, Math.min(32, t.reading.fontSize + delta)) : readingDefaults().fontSize
  if (size === t.reading.fontSize) return
  t.reading = { ...t.reading, fontSize: size }
  applyReading(t.reading)
  rememberReading(t.path, t.reading)
  updateDocInfo()
  renderStats('正文字号 · ' + size + ' px')
}

async function selectDiagramLine(start: number, lines: number) {
  const pages = srcMode.pages
  if (!pages?.page) return
  const tab = pages.tab
  let pos = start
  for (let n = 0; n < lines; n++) {
    await pages.select(pos, pos, 'none', false)
    const current = pages.page
    if (!current || tab !== pages.tab) return
    const newline = current.raw.indexOf('\n', pos-current.origin)
    if (newline < 0) break
    pos = current.origin + newline + 1
  }
  await pages.select(pos)
  srcMode.focus({preventScroll:true})
}
