import { proxy } from '../editor/instance'
import { configState, savePrefs } from '../settings/preferences'
import { clearInlineReveal } from '../editor/caret'
import { editorState } from '../editor/session'
import { srcMode } from './dom'
import { syncOutlineVisibility, refreshOutline } from '../library/outline'
import { updateCrumb, updateDocInfo } from './status'
import { library, sidebarSearchEl, backlinksPanel } from '../library/sidebar'
import { refreshBacklinks } from '../library/backlinks'
import type { SidebarTab, WindowMode } from '../ui'
import { createLibraryNote } from '../library/notes'
import { newDoc } from '../documents/open'
import { openSettings } from '../settings/controller'
import { relayoutSoon } from './layout'

// 纯布局部分可先于首个文档执行，不在这里刷新目录或请求大纲数据。
export function applyWorkspaceGeometry(): void {
  document.documentElement.dataset.brush = configState.prefs.brushCursor === false ? '0' : '1'
  document.documentElement.dataset.sidebar = configState.prefs.showSidebar ? '1' : '0'
  document.documentElement.dataset.sidebarTab = configState.prefs.sidebarTab
  document.documentElement.dataset.statusbar = configState.prefs.showStatusbar ? '1' : '0'
  // 兼容设置停靠等仍读 data-mode 的样式。
  document.documentElement.dataset.mode = configState.prefs.showSidebar ? 'detailed' : 'minimal'
  document.documentElement.style.setProperty('--sidebar-w', `${configState.prefs.sidebarWidth}px`)
  document.documentElement.style.setProperty('--content-inset', '28px')
  syncOutlineVisibility()
}

let foldMarksApplied: boolean | null = null
export function applyPrefs(): void {
  const foldNow = configState.prefs.foldMarks !== false
  if (foldMarksApplied !== null && foldMarksApplied !== foldNow) {
    // 开关只控制“光标离开后标记是否收起”；已挂载块若正在展开/收起要立即重渲染，
    // 否则当前屏保持旧状态，滚走再回来才变（UX2-03）。
    clearInlineReveal()
    void editorState.v?.refreshMounted()
  }
  foldMarksApplied = foldNow
  applyWorkspaceGeometry()
  proxy.ta.spellcheck = false
  srcMode.spellcheck = configState.prefs.spellcheck
  const quick = document.querySelector<HTMLElement>('[data-cmd="quick-export"]')
  if (quick)
    quick.textContent = '快速导出 · ' + { html: 'HTML', pdf: 'PDF', png: 'PNG' }[configState.prefs.exportFormat]
  applySidebarPanels()
  document
    .querySelector<HTMLButtonElement>('#icon-sidebar')
    ?.setAttribute('aria-pressed', configState.prefs.showSidebar ? 'true' : 'false')
  for (const b of document.querySelectorAll<HTMLButtonElement>('#shelf-dock .dock-btn[data-tab]')) {
    const on = configState.prefs.sidebarTab === b.dataset.tab
    b.setAttribute('aria-selected', on ? 'true' : 'false')
    b.classList.toggle('on', on)
  }
  updateCrumb()
  updateDocInfo()
  requestAnimationFrame(() => editorState.v?.update())
  void refreshOutline()
}

function applySidebarPanels(): void {
  const open = configState.prefs.showSidebar
  library.setOpen(open && configState.prefs.sidebarTab === 'files')
  sidebarSearchEl.hidden = !(open && configState.prefs.sidebarTab === 'search')
  backlinksPanel.setOpen(open && configState.prefs.sidebarTab === 'backlinks')
  if (open && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
}

export function setSidebarTab(tab: SidebarTab): void {
  configState.prefs.sidebarTab = tab
  configState.prefs.showSidebar = true
  savePrefs()
  applyPrefs()
}

export function toggleSidebar(): void {
  configState.prefs.showSidebar = !configState.prefs.showSidebar
  savePrefs()
  applyPrefs()
}

function setMode(mode: WindowMode): void {
  // 兼容旧命令：极简 = 收起侧栏，详细 = 打开侧栏。
  configState.prefs.mode = mode
  configState.prefs.showSidebar = mode === 'detailed'
  savePrefs()
  applyPrefs()
}

export function toggleMode(): void {
  setMode(configState.prefs.showSidebar ? 'minimal' : 'detailed')
}

export function wireSidebarChrome(): void {
  const dockTabs = [...document.querySelectorAll<HTMLButtonElement>('#shelf-dock .dock-btn[data-tab]')]
  // 三块内容区与 tab 关联（aria-controls 在 index.html；这里补 tabpanel 语义）。
  library.el.setAttribute('role', 'tabpanel')
  library.el.setAttribute('aria-labelledby', 'dock-files')
  sidebarSearchEl.setAttribute('role', 'tabpanel')
  sidebarSearchEl.setAttribute('aria-labelledby', 'dock-search')
  backlinksPanel.el.setAttribute('role', 'tabpanel')
  backlinksPanel.el.setAttribute('aria-labelledby', 'dock-backlinks')
  for (const b of dockTabs) {
    b.addEventListener('click', () => {
      const tab = b.dataset.tab as SidebarTab
      if (!tab) return
      if (configState.prefs.showSidebar && configState.prefs.sidebarTab === tab) return
      setSidebarTab(tab)
    })
    b.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const i = dockTabs.indexOf(b)
      let next = i
      if (e.key === 'ArrowRight') next = (i + 1) % dockTabs.length
      else if (e.key === 'ArrowLeft') next = (i - 1 + dockTabs.length) % dockTabs.length
      else if (e.key === 'Home') next = 0
      else next = dockTabs.length - 1
      const target = dockTabs[next]!
      setSidebarTab(target.dataset.tab as SidebarTab)
      target.focus({ preventScroll: true })
    })
  }
  document.querySelector('#sidebar-collapse')?.addEventListener('click', () => toggleSidebar())
  document.querySelector('#shelf-new')?.addEventListener('click', () => {
    if (configState.settings.notes_root) void createLibraryNote()
    else void newDoc()
  })
  document.querySelector('#shelf-settings')?.addEventListener('click', () => void openSettings())
  const split = document.querySelector<HTMLElement>('#sidebar-split')
  if (!split) return
  let dragging = false
  split.addEventListener('pointerdown', (e) => {
    if (!configState.prefs.showSidebar) return
    dragging = true
    split.classList.add('dragging')
    split.setPointerCapture(e.pointerId)
    e.preventDefault()
  })
  split.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const x = e.clientX
    const left = document.getElementById('sidebar')?.getBoundingClientRect().left ?? 0
    const next = Math.max(220, Math.min(420, x - left))
    configState.prefs.sidebarWidth = next
    document.documentElement.style.setProperty('--sidebar-w', `${next}px`)
    editorState.v?.update()
  })
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    split.classList.remove('dragging')
    try {
      split.releasePointerCapture(e.pointerId)
    } catch {
      /* */
    }
    savePrefs()
    relayoutSoon()
  }
  split.addEventListener('pointerup', endDrag)
  split.addEventListener('pointercancel', endDrag)
}
