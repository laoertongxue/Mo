import { invoke } from '@tauri-apps/api/core'
import { scroller, srcMode, caretEl } from '../app/dom'
import type { ParagraphEnd, Tab } from '../app/types'
import { gapPoint } from '../editor/block-source'
import { proxy } from '../editor/instance'
import { editorState, editTail, selection } from '../editor/session'
import { normToRaw } from '../proxy'
import { configState } from '../settings/preferences'
import { cur } from './session'

// 只记坐标，不保存正文、选中文字或输入法预编辑串。阅读位置与插入点可能相隔数百屏。
export type DocumentPosition = {
  index: number
  offset: number
  block: number
  raw: number
  kind: number
  endLine?: number
  gapIndex?: number
  sourceTop?: number
}

const key = 'md-document-positions-v1'
const enabled = () => configState.prefs.recordRecent && !configState.settings.recent_hidden
function positions(): Map<string, DocumentPosition> {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows)) return new Map()
    const valid = (n: number) => Number.isSafeInteger(n) && n >= 0
    return new Map(rows.filter(row => {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[1]) return false
      const p = row[1]
      return [p.index, p.block, p.raw, p.kind].every(valid) && Number.isFinite(p.offset) && p.offset >= 0 &&
        [p.endLine, p.gapIndex, p.sourceTop].every(n => n === undefined || valid(n))
    }).slice(-20))
  } catch { return new Map() }
}

function write(rows: Map<string, DocumentPosition>) {
  try {
    if (rows.size) localStorage.setItem(key, JSON.stringify([...rows].slice(-20)))
    else localStorage.removeItem(key)
  } catch { /* 本地存储不可用不影响打开或保存文件。 */ }
}

export function forgetPosition(path?: string) {
  const rows = positions()
  if (path) rows.delete(path)
  else rows.clear()
  write(rows)
}

export function readPosition(t: Tab): DocumentPosition | undefined {
  if (!t.path || !enabled() || !t.blocks.length) return
  const p = positions().get(t.path)
  if (!p) return
  // 文件可能在外部被截短或改成另一类块。不能把旧偏移写到新列表或表格标记里。
  if (p.index >= t.blocks.length) {
    p.index = t.blocks.length - 1
    p.offset = 0
  }
  if (t.blocks[p.block]?.kind !== p.kind) {
    p.block = p.index
    p.raw = 0
    p.endLine = undefined
  }
  return p
}

function capture(t: Tab): DocumentPosition | undefined {
  const { v, activeBlock, caretRaw, viewMode, splitLastSource } = editorState
  if (!t.blocks.length || !v || editorState.wholeDoc || editorState.srcComposing || proxy.ime.isComposing) return
  let block = activeBlock
  let raw = caretRaw
  const source = viewMode === 'source' || (viewMode === 'split' && splitLastSource)
  if (source) {
    // textarea 将 CRLF 折叠成 LF，块表使用原文件的 UTF-16 偏移。
    const r = srcMode.pages?.active ? srcMode.pages.selection() : undefined
    const pos = r ? (r.direction === 'backward' ? r.start : r.end) : normToRaw(t.fullRaw, srcMode.selectionDirection === 'backward' ? srcMode.selectionStart : srcMode.selectionEnd)
    let lo = 0, hi = t.blocks.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (v.metaAt(mid)!.u16_start <= pos) lo = mid
      else hi = mid
    }
    block = lo
    raw = Math.max(0, pos - v.metaAt(lo)!.u16_start)
  }
  const end = !source && editorState.atDocumentEnd ? t.paragraphEnd : undefined
  if (end) block = end.gap?.index ?? t.blocks.length - 1
  const meta = v.metaAt(block)
  if (!meta) return
  const index = viewMode === 'source' ? block : v.viewportBlock()
  const frame = v.blockFrame(index)
  if (!frame) return
  return {
    index, offset: viewMode === 'source' ? 0 : Math.max(0, scroller.scrollTop - frame.top),
    block, raw, kind: meta.kind, endLine: end?.line, gapIndex: end?.gap?.index,
    sourceTop: source ? Math.round(Math.max(0, srcMode.scrollTop)) : undefined,
  }
}

export function rememberPosition(t = cur()) {
  if (!t || cur() !== t || editTail.has(t.id)) return
  const p = capture(t)
  if (!p) return
  t.position = p
  // 放弃修改时磁盘仍是旧版本，避免用未保存稿的行号覆盖旧坐标。
  if (!t.path || t.dirty || !enabled() || !configState.settings.recent.includes(t.path)) return
  const rows = positions()
  rows.delete(t.path)
  rows.set(t.path, p)
  write(rows)
}

// 文末空白只是一个待输入的落点，重开时从磁盘稿重新求分隔符，不写入空行。
export async function resumeEnd(t: Tab, p: DocumentPosition) {
  if (p.endLine === undefined) return
  if (p.gapIndex !== undefined) {
    const meta = t.blocks[p.gapIndex]
    if (meta) return gapPoint(meta, p.gapIndex, p.endLine)
    return
  }
  if (p.block !== t.blocks.length - 1) return
  const end = await invoke<ParagraphEnd | null>('paragraph_end', { tab: t.id }).catch(() => null)
  if (end?.line === p.endLine) return end
}

export function wirePositions(returnToCaret: () => Promise<void>, lineOfCaret: () => number) {
  const back = document.createElement('button')
  back.type = 'button'
  back.id = 'return-to-caret'
  back.hidden = true
  scroller.parentElement!.appendChild(back)
  // 恢复阅读位置不挪动插入点。离屏时给出明确入口，组字和首键之前同步拉回视口。
  const frameAtCaret = () => {
    const { v, activeBlock, atDocumentEnd } = editorState
    if (!atDocumentEnd) return v.blockFrame(activeBlock)
    const gap = cur()?.paragraphEnd?.gap
    const frame = v.blockFrame(gap?.index ?? activeBlock - 1)
    if (!frame || gap) return frame
    return { top: frame.top + frame.height, height: 24 }
  }
  const outside = () => {
    const { activeBlock, wholeDoc, viewMode } = editorState
    if (viewMode === 'source' || wholeDoc || activeBlock < 0 || selection.spanSel ||
        (viewMode === 'split' && editorState.splitLastSource)) return false
    const frame = frameAtCaret()
    if (!frame) return false
    const top = frame.top - scroller.scrollTop
    if (top + frame.height < 0 || top >= scroller.clientHeight) return true
    if (frame.height + top < scroller.clientHeight && top >= 0) return false
    if (!caretEl.getClientRects().length) return false
    const caret = caretEl.getBoundingClientRect()
    const viewport = scroller.getBoundingClientRect()
    return caret.bottom < viewport.top || caret.top > viewport.bottom
  }
  const paint = () => {
    back.hidden = !outside()
    if (!back.hidden) {
      const label = '插入点在第 ' + lineOfCaret() + ' 行 · 回到插入点'
      if (back.textContent !== label) back.textContent = label
    }
  }
  let frameId = 0
  const refresh = () => {
    if (!frameId) frameId = requestAnimationFrame(() => { frameId = 0; paint() })
  }
  back.onmousedown = e => e.preventDefault()
  back.onclick = () => {
    proxy.ta.focus({ preventScroll: true })
    if (editorState.atDocumentEnd) reveal()
    else void returnToCaret().then(refresh)
  }
  const reveal = () => {
    if (!outside()) return
    const { v, activeBlock } = editorState
    const frame = frameAtCaret()
    if (!frame) return
    back.hidden = true
    if (frame.height > scroller.clientHeight && v.nodeAt(activeBlock) && caretEl.getClientRects().length) {
      const caret = caretEl.getBoundingClientRect()
      scroller.scrollTop += caret.top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.4
    } else {
      scroller.scrollTop = Math.max(0, frame.top - scroller.clientHeight * 0.35)
    }
    v.update()
    refresh()
  }
  // 有些输入路径只有 input。仍要在正文更新前挂载离屏的原段，不能把首字写在屏幕外。
  for (const event of ['beforeinput', 'compositionstart', 'input']) proxy.ta.addEventListener(event, reveal, true)
  window.addEventListener('resize', refresh)
  proxy.ta.addEventListener('focus', refresh)
  srcMode.addEventListener('focus', refresh)
  window.addEventListener('mo-tab-changed', refresh)
  scroller.addEventListener('scroll', refresh, { passive: true })
  refresh()
  let timer = 0
  const schedule = () => {
    clearTimeout(timer)
    refresh()
    const tab = cur()
    timer = window.setTimeout(() => rememberPosition(tab), 300)
  }
  for (const el of [scroller, srcMode]) el.addEventListener('scroll', schedule, { passive: true })
  for (const event of ['keyup', 'mouseup', 'selectionchange', 'input']) document.addEventListener(event, schedule)
  for (const event of ['pagehide', 'blur']) window.addEventListener(event, () => rememberPosition())
}
