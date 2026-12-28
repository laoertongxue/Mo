import type { Tab } from './types'
import { updateWelcome } from './actions'
import { selection, editorState } from '../editor/session'
import { ui, elementsOf, stats } from './dom'
import { proxy } from '../editor/instance'
import { docState, cur } from '../documents/session'
import { latWindow, latencies, timing, LAT_WIN } from '../editor/timing'
import { median } from '../diagnostics/metrics'
import { spanOrdered } from '../editor-context'
import { refreshOutline } from '../library/outline'
import { formatCrumb } from '../shell-flow'
import { configState } from '../settings/preferences'
import { outlinePanel } from '../library/sidebar'

export const statusState = {
  /** 状态栏的基础信息（M1 的测量结果）；`?diag` 时展开完整串，平时压成右下角精简指标。 */
  baseParts: [] as string[],
  selectionChars: 0,
  lastSavedAt: 0,
  docCharsCache: -1,
}
let statsExtra = ''
let statsTimer = 0
export const showDiag = /[?&](selftest|verify|all|diag)(?:=|&|$)/.test(location.search)

/** 中间栏：索引 / 首屏 / 总 / 按键。 */
function compactTimingText(): string {
  const bits: string[] = []
  if (statusState.baseParts[3]) bits.push(statusState.baseParts[3].replace(/^取索引/, '索引'))
  if (statusState.baseParts[4]) bits.push(compactFirstPaint(statusState.baseParts[4]))
  if (statusState.baseParts[5]) bits.push(statusState.baseParts[5])
  bits.push(latWindow.length > 0 ? `按键 ${median(latWindow).toFixed(1)} ms` : '按键 —')
  return bits.join(' · ')
}

/** `首屏 12.3 ms（布局 8.1 ms）` → 状态栏精简成 `首屏 12.3 ms`。 */
function compactFirstPaint(s: string): string {
  const m = /^首屏\s+([\d.]+)\s*ms/.exec(s)
  return m ? `首屏 ${m[1]} ms` : s
}

function selectionCountText(): string {
  const ord = spanOrdered(selection.spanSel)
  if (ord && (ord.b0 !== ord.b1 || ord.r0 !== ord.r1)) {
    return statusState.selectionChars > 0 ? `已选 ${statusState.selectionChars} 字` : ''
  }
  const a = proxy.ta.selectionStart ?? 0
  const b = proxy.ta.selectionEnd ?? a
  const n = editorState.wholeDoc ? Math.abs(b - a) : statusState.selectionChars
  return n > 0 ? `已选 ${n} 字` : ''
}

export function paintStats(): void {
  const bar = document.querySelector('#statusbar')
  bar?.classList.toggle('diag', showDiag)
  if (showDiag) {
    stats.textContent = [...statusState.baseParts, ...(statsExtra ? [statsExtra] : [])].join(' | ')
    if (ui.statusPerf) ui.statusPerf.textContent = compactTimingText()
  } else {
    stats.textContent = statsExtra || ''
    if (ui.statusPerf) ui.statusPerf.textContent = selectionCountText()
  }
  bar?.classList.toggle('flash', !showDiag && !!statsExtra)
}

export function renderStats(extra?: string) {
  statsExtra = extra ?? ''
  paintStats()
  if (showDiag || !extra) return
  clearTimeout(statsTimer)
  statsTimer = window.setTimeout(() => {
    statsExtra = ''
    paintStats()
  }, 4000)
}

/** 失败提示：叠在窗口底边，不推动正文。同一条替换上一条。 */
let failTimer = 0
export function reportFailure(message: string, action?: { label: string; run: () => void }): void {
  let el = document.getElementById('fail-toast')
  if (!el) {
    el = document.createElement('div')
    el.id = 'fail-toast'
    el.setAttribute('role', 'alert')
    document.body.appendChild(el)
  }
  el.replaceChildren()
  const msg = document.createElement('span')
  msg.textContent = message
  el.appendChild(msg)
  if (action) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = action.label
    btn.onclick = () => {
      el!.hidden = true
      action.run()
    }
    el.appendChild(btn)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  close.onclick = () => {
    el!.hidden = true
  }
  el.appendChild(close)
  el.hidden = false
  window.clearTimeout(failTimer)
  failTimer = window.setTimeout(() => {
    el!.hidden = true
  }, 6000)
}

// --- 窗口模式 / 上下文栏 / 文档信息 ------------------------------------

let docInfoTimer = 0
let lastCharText = '0 字'

export function docChars(): number {
  if (statusState.docCharsCache >= 0) return statusState.docCharsCache
  if (typeof editorState.v === 'undefined') return 0
  let n = 0
  for (let i = 0, c = editorState.v.metaCount(); i < c; i++) n += editorState.v.metaAt(i)?.chars ?? 0
  statusState.docCharsCache = n
  lastCharText = `${n.toLocaleString('zh-CN')} 字`
  return n
}

/** 编辑后块数/字数变了：先标脏，再防抖重算一次（4 万块逐块加也就几毫秒）。 */
export function scheduleDocInfo(): void {
  statusState.docCharsCache = -1
  clearTimeout(docInfoTimer)
  docInfoTimer = window.setTimeout(() => {
    updateDocInfo()
    updateDocStats()
    void refreshOutline()
  }, 160)
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function updateCrumb(): void {
  const el = document.getElementById('crumb')
  if (!el) return
  if (!docState.docPath) {
    el.textContent = '未命名'
    el.title = ''
    return
  }
  const folder = formatCrumb(docState.docPath, configState.notesRootCanon || configState.settings.notes_root || '')
  const parts = folder.split(/\s*\/\s*/).filter(Boolean)
  el.textContent = parts.length > 3 ? '… / ' + parts.slice(-2).join(' / ') : folder
  el.title = docState.docPath
}

function lineOfCaret(): number {
  if (editorState.wholeDoc) return 1
  const idx = editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? -1)
  if (idx < 0) return 1
  return editorState.v?.metaAt(idx)?.start_line ?? 1
}

export function updateDirtyUI(): void {
  if (ui.statusSaved) {
    const tab = cur()
    const protectedAt = tab && draftProtectedAt.get(tab)
    const label = docState.dirty
      ? protectedAt ? `未保存 · 草稿 ${fmtTime(protectedAt)}` : '未保存 · 点击保存'
      : statusState.lastSavedAt > 0
        ? `已保存 · ${fmtTime(statusState.lastSavedAt)}`
        : '已保存'
    if (ui.statusSaved.textContent !== label) ui.statusSaved.textContent = label
    ui.statusSaved.classList.toggle('is-dirty', docState.dirty)
    ui.statusSaved.title = docState.dirty ? (cur()?.path ? '点击保存到当前文件' : '点击另存为') : ''
  }
  if (ui.statusChars && ui.statusChars.textContent !== lastCharText) ui.statusChars.textContent = lastCharText
  if (ui.statusLine) {
    const line = `第 ${lineOfCaret()} 行`
    if (ui.statusLine.textContent !== line) ui.statusLine.textContent = line
  }
  outlinePanel.setCurrent(
    editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? 0),
  )
  if (!showDiag) paintStats()
  updateWelcome()
}

export function updateDocInfo(): void {
  if (typeof editorState.v === 'undefined') return
  const chars = docChars()
  lastCharText = `${chars.toLocaleString('zh-CN')} 字`
  if (ui.statusChars) ui.statusChars.textContent = lastCharText
  updateDirtyUI()
}

/** 状态栏的文档信息（KB / 块 / 挂载元素）：切标签、打开新文档、编辑后刷新。 */
export function updateDocStats(): void {
  if (typeof editorState.v === 'undefined') return
  const t = cur()
  if (!t) return
  // 启动早期 / 切标签时 baseParts 可能还没灌过首屏基线，至少保证右下角三项有值。
  while (statusState.baseParts.length < 3) statusState.baseParts.push('')
  statusState.baseParts[0] = `${Math.round((t.byteLen || 0) / 1024)} KB`
  statusState.baseParts[1] = `${editorState.v.metaCount()} 块`
  statusState.baseParts[2] = `挂载 ${editorState.v.mountedCount()} 块 / ${elementsOf()} 元素`
  if (statusState.baseParts.length >= 9) {
    statusState.baseParts[7] = `每行 ${editorState.v.calibratedCharsPerLine().toFixed(0)} 字`
    statusState.baseParts[8] = `估算偏差 ${editorState.v.worstKind()}`
  }
  paintStats()
}

export function noteLatency(ms: number) {
  if (timing.collectAllLat) latencies.push(ms)
  latWindow.push(ms)
  if (latWindow.length > LAT_WIN) latWindow.shift()
  if (!showDiag) paintStats()
}

/** 独立于状态栏和短时 toast，多文档失败互不覆盖。 */
export const draftProtectedAt = new WeakMap<Tab, number>()

export function clearDocumentAlert(t: Tab, kind: 'save' | 'draft' | 'read') {
  document.getElementById(`document-${kind}-${t.id}`)?.remove()
}

export function documentAlert(t: Tab, kind: 'save' | 'draft' | 'read', message: string,
  retry: () => Promise<unknown>, saveAs?: () => Promise<unknown>) {
  let host = document.getElementById('document-alerts')
  if (!host) {
    host = document.createElement('div')
    host.id = 'document-alerts'
    document.body.appendChild(host)
  }
  clearDocumentAlert(t, kind)
  const row = document.createElement('div')
  row.id = `document-${kind}-${t.id}`
  row.setAttribute('role', 'alert')
  const msg = document.createElement('span')
  msg.textContent = `${t.path || '未命名 · ' + t.id}　${message}`
  row.append(msg)
  function action(label: string, run: () => Promise<unknown>) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.onclick = async () => {
      const buttons = row.querySelectorAll('button')
      buttons.forEach(b => b.disabled = true)
      try { await run() } finally { buttons.forEach(b => b.disabled = false) }
    }
    row.append(button)
  }
  action('重试', retry)
  if (saveAs) action('另存为', saveAs)
  host.append(row)
}
