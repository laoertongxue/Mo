import type { Tab } from './types'
import { updateWelcome } from './actions'
import { selection, editorState } from '../editor/session'
import { content, ui, elementsOf, stats, srcMode } from './dom'
import { proxy } from '../editor/instance'
import { docState, cur } from '../documents/session'
import { renameCurrentDoc, saveTab } from '../documents/actions'
import { documentName, titleStem } from '../document-title'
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
  const n = editorState.v.characterCount()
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
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = titleStem(documentName(cur()))
    button.title = '点击编辑标题，回车进入正文'
    button.onclick = () => void renameCurrentDoc(true)
    el.replaceChildren(button)
    el.title = ''
    return
  }
  const folder = formatCrumb(docState.docPath, configState.notesRootCanon || configState.settings.notes_root || '')
  const parts = folder.split(/\s*\/\s*/).filter(Boolean)
  el.textContent = parts.length > 3 ? '… / ' + parts.slice(-2).join(' / ') : folder
  el.title = docState.docPath
}

export function lineOfCaret(): number {
  if (editorState.wholeDoc) return 1
  if (editorState.atDocumentEnd) return cur()?.paragraphEnd?.line ?? 1
  const idx = editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? -1)
  if (idx < 0) return 1
  const first = editorState.v?.metaAt(idx)?.start_line ?? 1
  if (idx !== editorState.activeBlock || editorState.caretRaw <= 0) return first
  return first + (editorState.activeRaw.slice(0, editorState.caretRaw).match(/\n/g)?.length ?? 0)
}

function saveFeedback(t: Tab, protectedAt: number | undefined, failed: boolean, draftFailed: boolean) {
  const pending = t.path ? '修改未保存' : '未保存为文件'
  const protectedDraft = !!protectedAt && !draftFailed
  if (t.saving) return '保存中…'
  if (failed) {
    if (draftFailed) return '保存失败 · 草稿保护失败'
    if (protectedDraft) return '保存失败 · 草稿已保护'
    return t.path ? '保存失败' : '保存失败 · 未保存为文件'
  }
  if (draftFailed) return '草稿保护失败 · ' + pending
  if (!t.path || t.dirty) return protectedDraft ? '草稿已保护 · ' + pending : pending
  return t.savedAt && t.rev ? `已保存 · ${fmtTime(t.savedAt)}` : '已保存'
}

export function updateDirtyUI(): void {
  const tab = cur()
  const alerts = document.getElementById('document-alerts')
  if (alerts) {
    for (const row of alerts.querySelectorAll<HTMLElement>('[data-tab]')) row.hidden = row.dataset.tab !== tab?.id
    const double = tab && document.getElementById('document-save-' + tab.id) && document.getElementById('document-draft-' + tab.id)
    alerts.classList.toggle('both-failed', !!double)
  }
  content.toggleAttribute('data-empty', tab?.blocks.length === 0)
  const button = ui.statusSaved
  if (button && tab) {
    const protectedAt = draftProtectedAt.get(tab)
    const failed = !!document.getElementById('document-save-' + tab.id)
    const draftFailed = !!document.getElementById('document-draft-' + tab.id)
    const latest = tab.protectedRevision === undefined || tab.protectedRevision === tab.rev
    const label = saveFeedback(tab, latest ? protectedAt : undefined, failed, draftFailed)
    if (button.textContent !== label) button.textContent = label
    const actionable = !tab.saving && (!tab.path || tab.dirty || failed)
    button.classList.toggle('is-dirty', actionable)
    button.classList.toggle('is-failed', !tab.saving && (failed || draftFailed))
    button.toggleAttribute('disabled', !!tab.saving)
    const hint = actionable ? (tab.path ? '点击保存到当前文件' : '点击选择保存位置') : ''
    button.title = [label, !actionable && '查看保存详情', protectedAt && '上次草稿保护 ' + fmtTime(protectedAt), hint].filter(Boolean).join(' · ')
    // 现有工具栏处理脏文稿。尚未输入的空文稿也可以直接选位置。
    button.onclick = actionable && !tab.dirty ? () => void saveTab(tab) : null
  }
  if (ui.statusChars && ui.statusChars.textContent !== lastCharText) ui.statusChars.textContent = lastCharText
  if (ui.statusLine) {
    const line = `第 ${lineOfCaret()} 行`
    if (ui.statusLine.textContent !== line) ui.statusLine.textContent = line
  }
  outlinePanel.setCurrent(
    editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? 0),
  )
  // 普通视图没有按键计时，编辑提交已刷新选区，无须每键重写状态栏。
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
  // 普通视图没有按键计时，编辑提交已刷新选区，无须每键重写状态栏。
}

/** 独立于状态栏和短时 toast，多文档失败互不覆盖。 */
export const draftProtectedAt = new WeakMap<Tab, number>()

export function clearDocumentAlert(t: Tab, kind: 'save' | 'draft' | 'read') {
  const row = document.getElementById(`document-${kind}-${t.id}`)
  if (!row) return
  row.remove()
  if (kind !== 'read' && cur() === t) updateDirtyUI()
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
  row.dataset.tab = t.id
  row.hidden = cur() !== t
  row.id = `document-${kind}-${t.id}`
  row.setAttribute('role', 'alert')
  const msg = document.createElement('span')
  msg.textContent = `${t.path || t.draftTitle || '未命名 · ' + t.id}　${message}`
  row.append(msg)
  function action(label: string, run: () => Promise<unknown>) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.onclick = async () => {
      const buttons = row.querySelectorAll('button')
      buttons.forEach(b => b.disabled = true)
      try {
        await run()
        if (!row.isConnected && cur() === t && !document.querySelector('.modal-back, dialog[open]') &&
            (document.activeElement === document.body || document.activeElement === button)) {
          const source = editorState.viewMode === 'source' || (editorState.viewMode === 'split' && editorState.splitLastSource)
          const input = source ? srcMode : proxy.ta
          input.focus({ preventScroll: true })
        }
      } finally { buttons.forEach(b => b.disabled = false) }
    }
    row.append(button)
  }
  action('重试', retry)
  if (kind === 'draft') action('抢救文稿', async () => {
    if (cur() === t) document.dispatchEvent(new CustomEvent('mo-save-info'))
  })
  if (kind === 'save' && t.path && /其他程序修改/.test(message)) {
    action('比较两份', async () => {
      if (cur() === t) document.dispatchEvent(new CustomEvent('mo-compare-current'))
    })
  }
  if (saveAs) action('另存为', saveAs)
  host.append(row)
  if (kind !== 'read' && cur() === t) updateDirtyUI()
}
