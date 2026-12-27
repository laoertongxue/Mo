import { srcModeOn, editorState, enqueueTabEdit, editTail } from './session'
import { sourceOf, blockMeta, eolOf } from './block-source'
import { proxy } from './instance'
import { type TextChange, tidyProse, combineChanges } from '../writing'
import { cur, tid, docState } from '../documents/session'
import { readOnly } from './modes'
import { editingSource } from './focus'
import { srcMode } from '../app/dom'
import { invoke } from '@tauri-apps/api/core'
import { clearSpan } from './selection'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView, setViewMode, sourceState } from './source'
import { renderStats, reportFailure, updateDocInfo } from '../app/status'
import { KIND } from '../virtual'
import { activateBlock } from './activation'
import { normToRaw, rawToNorm } from '../proxy'
import { readingDefaults, applyReading, rememberReading } from '../settings/reading'

/** 文档级命令一次提交，保留已存在的 CRLF 和撤销边界。 */
async function writingEdit(plan: (raw: string) => TextChange | null, label: string) {
  const t = cur()
  if (!t || readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  const tab = t.id
  const wasSource = editingSource()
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
      const pos = Math.min(at, srcMode.value.length)
      srcMode.setSelectionRange(pos, pos)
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

export function tidyDocument() {
  const index = editorState.activeBlock
  const offset = editorState.caretRaw
  const tab = tid()
  let applied = false
  return writingEdit((raw) => {
    const changes: TextChange[] = []
    for (let i = 0; i < editorState.v.metaCount(); i++) {
      const m = editorState.v.metaAt(i)!
      if (m.kind > KIND.H4 && m.kind !== KIND.QUOTE && m.kind !== KIND.LIST) continue
      const start = m.u16_start
      const end = editorState.v.metaAt(i + 1)?.u16_start ?? raw.length
      const before = raw.slice(start, end)
      if (/^\s*(?:---|\+\+\+|~~~|```|\$\$)/m.test(before)) continue
      const text = tidyProse(before)
      if (text !== before) changes.push({ start, end, text })
    }
    applied = changes.length > 0
    if (!applied) renderStats('没有需要整理的中文正文')
    return combineChanges(raw, changes)
  }, '中文排版已整理').then(async () => {
    if (
      !applied ||
      tab !== docState.curId ||
      index < 0 ||
      editingSource() ||
      !editorState.v.metaAt(index) ||
      editTail.has(tab)
    )
      return
    const src = await sourceOf(index, tab)
    if (tab !== docState.curId || src === null || editTail.has(tab)) return
    await editorState.v.ensureBlockVisible(index)
    if (tab === docState.curId) await activateBlock(index, src, Math.min(src.length, offset))
  })
}

export function insertDiagram(text: string) {
  // 追加到当前块后，避免把列表、表格或代码块从中间拆开。
  const index = editingSource() ? -1 : editorState.activeBlock
  const sourceAt = srcMode.selectionStart
  const tab = tid()
  let inserted = -1
  return writingEdit((raw) => {
    let at = index
    if (index < 0) {
      const pos = normToRaw(raw, sourceAt)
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
    return { start, end: start, text: (prefix + text + '\n\n').replace(/\n/g, eolOf(raw)) }
  }, '已插入图表').then(async ok => {
    if (!ok || inserted < 0 || tab !== docState.curId || editTail.has(tab)) return
    if (srcModeOn) {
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
  // textarea 的 setSelectionRange 不保证为了新插入点滚动。测量同宽、同换行规则的前缀。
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
