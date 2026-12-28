import { syncWholeSelection, drawCaret, clearCellRange } from './actions'
import { ui, scroller, caretEl, srcMode, content } from '../app/dom'
import { proxy } from './instance'
import { renderStats } from '../app/status'
import { editorState } from './session'
import { hideModeHint } from '../ui/mode-hints'
import { tid, docState } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'

// --- Typora 对齐：专注 / 只读 / 缩放 / 全屏 / 保存所有 / 复制为 -----------

const FOCUS_KEY = 'md-focus-mode'
const ZOOM_KEY = 'md-view-zoom'
export let focusMode = localStorage.getItem(FOCUS_KEY) === '1'
/** 视图缩放倍数（缩的是 WebView，不是字号）。 */
export let viewZoom = Number(localStorage.getItem(ZOOM_KEY)) || 1
export let fullscreen = false
export let readOnly = false

/**
 * 专注模式：只亮当前块，其余压暗。
 *
 * 在 `activateBlock` / `applyEdit` / 切换专注 / 虚拟滚动重挂时调用——
 * 不进 `drawCaret`（按键热路径）。块未变时不扫 DOM；chip 文案只在开关变化时写。
 */
let focusPaintBlock = -2
let focusPaintOn = false
let focusChipOn: boolean | null = null
export function applyFocusMark(): void {
  const root = document.getElementById('content')
  if (!root) return
  root.classList.toggle('focus-mode', focusMode)
  syncWholeSelection()
  if (ui.statusFocus && focusChipOn !== focusMode) {
    ui.statusFocus.classList.toggle('on', focusMode)
    ui.statusFocus.textContent = '专注'
    ui.statusFocus.setAttribute('aria-pressed', focusMode ? 'true' : 'false')
    focusChipOn = focusMode
  }
  // activeBlock 为 -1（刚开始打开/刚全选）时不能一个 .focus 都没有，否则整篇 0.3 透明；
  // 专注模式下回退到视口中的块，用户点正文后由 activeBlock 接管。
  let want = focusMode && !editorState.wholeDoc ? editorState.activeBlock : -1
  // 全选删除→撤销恢复长文时 activeBlock=caret_block=0 但 scroll 仍在文末，nodeAt(0) 未挂载；
  // 不过滤会一个 .focus 都不标 → 整篇 0.3 透明（真机复现）。不在视口就回退视口块。
  if (focusMode && !editorState.wholeDoc && want >= 0 && !editorState.v?.nodeAt(want)) want = -1
  if (focusMode && !editorState.wholeDoc && want < 0 && (editorState.v?.metaCount() ?? 0) > 0) {
    want = editorState.v?.viewportBlock() ?? 0
  }
  const next = want >= 0 ? (editorState.v?.nodeAt(want) ?? null) : null
  if (focusPaintOn === focusMode && focusPaintBlock === want && (!next || next.classList.contains('focus'))) {
    return
  }
  for (const el of root.querySelectorAll<HTMLElement>('.blk.focus')) el.classList.remove('focus')
  if (next) next.classList.add('focus')
  focusPaintOn = focusMode
  focusPaintBlock = want
}

export function toggleFocusMode(): void {
  focusMode = !focusMode
  localStorage.setItem(FOCUS_KEY, focusMode ? '1' : '0')
  applyFocusMark()
}

const TYPEWRITER_KEY = 'md-typewriter'
export let typewriterMode = localStorage.getItem(TYPEWRITER_KEY) === '1'
export let zenMode = false

export function applyTypewriterChrome(): void {
  scroller.classList.toggle('typewriter', typewriterMode)
  if (ui.statusTypewriter) {
    ui.statusTypewriter.classList.toggle('on', typewriterMode)
    ui.statusTypewriter.textContent = '打字机'
    ui.statusTypewriter.setAttribute('aria-pressed', typewriterMode ? 'true' : 'false')
  }
}

export function toggleTypewriterMode(): void {
  typewriterMode = !typewriterMode
  localStorage.setItem(TYPEWRITER_KEY, typewriterMode ? '1' : '0')
  applyTypewriterChrome()
  if (typewriterMode) drawCaret()
}

/** 打字机：把当前光标行滚到视口中部。 */
export function keepTypewriter(rect: DOMRect): void {
  if (!typewriterMode || editorState.viewMode === 'source') return
  const mid = scroller.clientHeight * 0.45
  const host = scroller.getBoundingClientRect()
  const y = rect.top - host.top + scroller.scrollTop
  const next = Math.max(0, y - mid)
  if (Math.abs(scroller.scrollTop - next) > 2) scroller.scrollTop = next
}

let zenTimeout = 0
let atBottom = false
function showExit() {
  const exit = document.getElementById('zen-exit')
  if (!exit) return
  clearTimeout(zenTimeout)
  exit.classList.add('visible')
  zenTimeout = window.setTimeout(() => exit.classList.remove('visible'), 2400)
}

function onZenPointer(e: PointerEvent) {
  if (e.buttons || e.pointerType === 'touch') return
  const near = e.clientY >= innerHeight - 64
  if (near && !atBottom) showExit()
  atBottom = near
}

export function applyZenChrome(): void {
  hideModeHint()
  document.documentElement.dataset.zen = zenMode ? '1' : '0'
  if (ui.statusZen) {
    ui.statusZen.classList.toggle('on', zenMode)
    ui.statusZen.textContent = '禅'
    ui.statusZen.setAttribute('aria-pressed', zenMode ? 'true' : 'false')
  }
  clearTimeout(zenTimeout)
  atBottom = false
  if (zenMode) {
    window.addEventListener('pointermove', onZenPointer, { passive: true })
    showExit()
  } else {
    window.removeEventListener('pointermove', onZenPointer)
    document.getElementById('zen-exit')?.classList.remove('visible')
  }
  requestAnimationFrame(() => editorState.v?.update())
}

export function toggleZenMode(on?: boolean): void {
  const want = on ?? !zenMode
  if (want === zenMode) {
    applyZenChrome()
    return
  }
  // 禅模式只靠 CSS 藏书架 / 大纲 / 文档栏 / 状态栏；不动偏好，退出时自然恢复。
  const tab = tid()
  const index = editorState.activeBlock
  const rect = caretEl.getBoundingClientRect()
  const restoreEditor = document.activeElement === (want ? ui.statusZen : document.getElementById('zen-exit'))
  zenMode = want
  applyZenChrome()
  if (restoreEditor) {
    const source = editorState.viewMode === 'source' || (editorState.viewMode === 'split' && editorState.splitLastSource)
    ;(source ? srcMode : proxy.ta).focus({ preventScroll: true })
  }
  if (index >= 0 && rect.height && editorState.viewMode !== 'source') {
    requestAnimationFrame(() => {
      if (tab !== docState.curId || index !== editorState.activeBlock || zenMode !== want) return
      drawCaret()
      if (typewriterMode) return
      const next = caretEl.getBoundingClientRect()
      if (next.height) scroller.scrollTop += next.top - rect.top
    })
  }
}

export async function applyZoom(z: number): Promise<void> {
  viewZoom = Math.min(2, Math.max(0.5, Math.round(z * 100) / 100))
  localStorage.setItem(ZOOM_KEY, String(viewZoom))
  try {
    await invoke('set_view_zoom', { factor: viewZoom })
    renderStats(`缩放 ${Math.round(viewZoom * 100)}%`)
  } catch (e) {
    renderStats(`缩放失败：${String(e)}`)
  }
}

export async function toggleFullscreen(): Promise<void> {
  fullscreen = !fullscreen
  try {
    await invoke('set_fullscreen', { on: fullscreen })
    renderStats(fullscreen ? '全屏' : '已退出全屏')
  } catch (e) {
    fullscreen = !fullscreen
    renderStats(`全屏切换失败：${String(e)}`)
  }
}

/** 只读：Rust 侧拦所有改文档的调用；前端只负责让 textarea 收不到输入。 */
export async function setReadOnly(on: boolean): Promise<void> {
  try {
    await invoke('set_read_only', { on })
  } catch (e) {
    // Rust 侧没切成功就别改前端状态，否则两边不一致（看起来只读、其实能改）。
    renderStats(`只读切换失败：${String(e)}`)
    return
  }
  readOnly = on
  const badge = document.getElementById('leave-readonly')
  if (badge) badge.hidden = !on
  proxy.ta.readOnly = on
  srcMode.readOnly = on
  // 只读时不暴露表格列宽手柄/框选（wireTable 只读早退）；退出只读后重挂已挂载块补回接线。
  if (on) {
    clearCellRange()
    content.querySelectorAll('.col-resize').forEach((n) => n.remove())
  } else {
    void editorState.v?.refreshMounted()
  }
  renderStats(on ? '只读模式：开（不能编辑）' : '只读模式：关')
}
