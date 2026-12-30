import { baseCommands, openCommandPalette, openRecentDocument, commandPalette } from './palette'
import { ui, srcMode } from './dom'
import { proxy } from '../editor/instance'
import { toggleSourceMode, toggleSplitPreview } from '../editor/source'
import { newDoc } from '../documents/open'
import { toggleSidebar, setSidebarTab } from './sidebar'
import { toggleOutline, setOutline } from '../library/outline'
import {
  toggleFocusMode,
  toggleTypewriterMode,
  toggleZenMode,
  applyFocusMark,
  applyTypewriterChrome,
  applyZenChrome,
  setReadOnly,
  readOnly,
  toggleFullscreen,
  applyZoom,
  viewZoom,
  zenMode,
  fullscreen,
} from '../editor/modes'
import {
  showWordCount,
  doOpen,
  revealInFinder,
  copyDocPath,
  renameCurrentDoc,
  toggleStatusbar,
} from '../documents/files'
import { docState, cur } from '../documents/session'
import { showSaveInfo } from '../documents/save-info'
import { doSave, doSaveAs, saveAll } from '../documents/save'
import { relayoutNow, syncSrcButtons } from './layout'
import { decideRunCmd } from '../editor-context'
import { modalStack } from '../ui/modal'
import { textEntryFocused, modalLayerOpen } from '../editor/focus'
import { editorState } from '../editor/session'
import { openSettings, settingsPanel } from '../settings/controller'
import { tidyDocument } from '../editor/writing-actions'
import { phonePreview } from '../export/preview'
import { await_closeTab } from '../documents/lifecycle'
import { doUndo, doRedo } from '../editor/history'
import { copyRendered, copyPlainText, copyHtml, copyMarkdown, pickImage } from '../editor/clipboard'
import { selectAll, exitWholeSelection } from '../editor/select-all'
import { openSearch, searchPanel, closeSearchPanel } from '../editor/search'
import { runBlockCommand } from '../editor/paragraphs'
import type { BlockCommand } from '../paragraph'
import { insertFootnote, insertToc } from '../editor/insert'
import { checkUpdates } from './updates'
import { runInline } from '../editor/formatting'
import type { InlineCommand } from '../inline-format'
import { printDocument, doExport, openExport, exportPanel } from '../export/document'
import { chooseLibrary } from './welcome'
import { showAbout, showShortcuts, lookUpSelection } from './help'
import { configState } from '../settings/preferences'
import { library, mindmapView, presentView, outlinePanel } from '../library/sidebar'
import { toggleReadingPanel, readingPanel, readingDocked, closeReadingPanel } from '../settings/reading-panel'
import { openMindmap, openPresent, closeModeViews } from './views'
import { openHistory, trashPanel, trashCurrentFile, historyPanel } from '../documents/history'
import { syncCurrent, syncRoot } from '../sync/documents'
import { setDefaultApp } from './desktop'
import { listen } from '@tauri-apps/api/event'
import { toolsBar } from '../editor/selection-tools'
import { slashMenu, wikilinkMenu } from '../editor/completion'
import { bindModeHint, wireModeHints } from '../ui/mode-hints'

export function wireToolbar() {
  // 顶栏：源码切换。
  ui.sourceBtn?.addEventListener('click', () => void toggleSourceMode())
  document.querySelector('#leave-readonly')?.addEventListener('click', async () => {
    if (!readOnly) return
    await setReadOnly(false)
    if (!readOnly) (document.documentElement.dataset.view === 'source' ? srcMode : proxy.ta).focus({ preventScroll: true })
  })
  document.querySelector('#tab-add')?.addEventListener('click', () => void newDoc())
  document.querySelector('#tabs')?.addEventListener(
    'wheel',
    (e) => {
      const w = e as WheelEvent
      if (Math.abs(w.deltaY) <= Math.abs(w.deltaX)) return
      const el = w.currentTarget as HTMLElement
      el.scrollLeft += w.deltaY
      w.preventDefault()
    },
    { passive: false },
  )
  document.querySelector('#icon-sidebar')?.addEventListener('click', () => toggleSidebar())
  document.querySelector('#icon-outline')?.addEventListener('click', toggleOutline)
  wireModeHints()
  for (const [button, id, toggle] of [
    [ui.statusFocus, 'focus', toggleFocusMode],
    [ui.statusTypewriter, 'typewriter', toggleTypewriterMode],
    [ui.statusZen, 'zen', toggleZenMode],
  ] as const) {
    if (!button) continue
    bindModeHint(button, id)
    // 鼠标操作保留选区和输入焦点，Tab 导航仍按普通按钮处理。
    button.addEventListener('mousedown', e => e.preventDefault())
    button.addEventListener('click', () => toggle())
  }
  const exitZen = document.getElementById('zen-exit')
  exitZen?.addEventListener('mousedown', e => e.preventDefault())
  exitZen?.addEventListener('click', () => toggleZenMode(false))
  ui.statusChars?.addEventListener('click', () => showWordCount())
  ui.statusSaved?.addEventListener('click', () => {
    if (docState.dirty) void doSave()
    else if (cur()?.path) void showSaveInfo()
  })
  document.getElementById('status-details')?.addEventListener('click', () => void showSaveInfo())
  document.addEventListener('mo-save-info', () => void showSaveInfo())
  document.addEventListener('mo-compare-current', () => void showSaveInfo(true))
  ui.splitBtn?.addEventListener('click', () => void toggleSplitPreview())
  applyFocusMark()
  applyTypewriterChrome()
  applyZenChrome()
  syncSrcButtons()

  // 「更多」菜单。
  const moreBtn = document.querySelector<HTMLButtonElement>('#icon-more')!
  const moreMenu = document.querySelector<HTMLElement>('#more-menu')!
  const widths = [...moreMenu.querySelectorAll<HTMLButtonElement>('button[data-width]')]
  const editorFocused = () => document.activeElement === proxy.ta || document.activeElement === srcMode
  // 鼠标连续比较版心时保留输入焦点和选区，键盘打开菜单仍交给菜单项。
  const keepEditorFocus = (event: MouseEvent) => {
    if (editorFocused()) event.preventDefault()
  }
  moreBtn.addEventListener('mousedown', keepEditorFocus)
  function setPageWidth(width: string) {
    document.documentElement.dataset.pageWidth = width
    for (const button of widths) button.setAttribute('aria-checked', String(button.dataset.width === width))
  }
  let savedWidth = 'default'
  try {
    const saved = sessionStorage.getItem('mo-page-width')
    if (saved && widths.some(button => button.dataset.width === saved)) savedWidth = saved
  } catch { /* 存储受限时仍允许本窗口预览。 */ }
  setPageWidth(savedWidth)
  // 启动时首篇可能已经按文稿版心挂载。
  if (savedWidth !== 'default') relayoutNow()
  for (const button of widths) {
    button.addEventListener('mousedown', keepEditorFocus)
    button.onclick = () => {
      const width = button.dataset.width!
      if (width === document.documentElement.dataset.pageWidth) return
      setPageWidth(width)
      try { sessionStorage.setItem('mo-page-width', width) } catch { /* 仅保留当前视图。 */ }
      relayoutNow()
    }
  }
  const menuItems = (): HTMLButtonElement[] => [
    ...moreMenu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'),
  ]
  const setMenu = (open: boolean, restoreFocus = false, last = false): void => {
    const was = !moreMenu.hidden
    moreMenu.hidden = !open
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (open) {
      // 随菜单一起移交焦点，连续方向键不会在下一帧又跳回首项。
      if (!editorFocused()) menuItems().at(last ? -1 : 0)?.focus()
    } else if (restoreFocus && was && !editorFocused()) {
      moreBtn.focus({ preventScroll: true })
    }
  }
  moreBtn.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    setMenu(true, false, e.key === 'ArrowUp')
  })
  moreMenu.addEventListener('keydown', (e) => {
    const items = menuItems()
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setMenu(false, true)
    } else if (e.key === 'Tab') {
      setMenu(false, true)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      let next = i
      if (e.key === 'ArrowDown') next = (i + 1 + items.length) % items.length
      else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length
      else if (e.key === 'Home') next = 0
      else next = items.length - 1
      items[next]?.focus()
    }
  })
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    setMenu(Boolean(moreMenu.hidden))
  })
  // 更多菜单与原生菜单栏共用一套分发：Rust 侧菜单条目的 id 就是这里的 case 值。
  const runCmd = (cmd: string | undefined): void => {
    // 原生菜单「全选」：源码 textarea 聚焦时也必须选源码本身（textEntryFocused 豁免了正文代理/源码框）。
    if (cmd === 'select-all' && document.activeElement === srcMode) {
      srcMode.select()
      return
    }
    // 原生菜单加速键会绕过 DOM keydown：在这里给文本控件/弹层做第二道保护（决策矩阵见 editor-context）。
    const typing = textEntryFocused()
    const action = decideRunCmd(cmd, typing, modalLayerOpen())
    if (action === 'select-all') {
      const ae = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
      ae?.select?.()
      return
    }
    if (action === 'undo' || action === 'redo') {
      try {
        document.execCommand(action)
      } catch {
        /* 浏览器不支持时忽略 */
      }
      return
    }
    if (action === 'skip') return
    if (modalLayerOpen() && cmd !== 'save') return
    if (proxy.ime.isComposing || editorState.srcComposing) return
    if (document.querySelector('.writing-preview[open], .sync-review[open]')) return
    if (
      (cmd === 'navigate' || cmd === 'tidy' || cmd === 'phone-preview') &&
      (textEntryFocused() || modalLayerOpen() || editorState.srcComposing || proxy.ime.isComposing)
    )
      return
    switch (cmd) {
      case 'new':
        void newDoc()
        break
      case 'open':
        void doOpen()
        break
      case 'save':
        void doSave()
        break
      case 'save-as':
        void doSaveAs()
        break
      case 'save-all':
        void saveAll()
        break
      case 'reveal-in-finder':
        void revealInFinder()
        break
      case 'copy-path':
        void copyDocPath()
        break
      case 'rename':
        void renameCurrentDoc()
        break
      case 'edit-tags':
        void openSettings('tags')
        break
      case 'toggle-statusbar':
        toggleStatusbar()
        break
      case 'reopen-tab':
      case 'quick-open':
      case 'scroll-selection':
      case 'navigate':
      case 'outline':
        if (!typing && !modalStack.length) baseCommands.find(c => c.id === cmd)?.run()
        break
      case 'tidy':
        void tidyDocument()
        break
      case 'phone-preview':
        void phonePreview()
        break
      case 'word-count':
        showWordCount()
        break
      case 'close-tab':
        if (docState.curId) await_closeTab(docState.curId)
        break
      case 'undo':
        void doUndo()
        break
      case 'redo':
        void doRedo()
        break
      case 'copy':
        if (!typing) void copyRendered()
        break
      case 'select-all':
        void selectAll()
        break
      case 'find':
        void openSearch()
        break
      case 'p':
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
      case 'quote':
      case 'ul':
      case 'ol':
      case 'task':
      case 'code':
      case 'math':
      case 'callout':
      case 'hr':
      case 'table':
        if (!typing) void runBlockCommand(cmd as BlockCommand)
        break
      case 'footnote':
        if (!typing) void insertFootnote()
        break
      case 'toc':
        if (!typing) void insertToc()
        break
      case 'check-update':
        void checkUpdates(true)
        break
      case 'copy-plain':
        if (!typing) void copyPlainText()
        break
      case 'copy-html':
        if (!typing) void copyHtml()
        break
      case 'copy-markdown':
        if (!typing) void copyMarkdown()
        break
      case 'bold':
      case 'italic':
      case 'inline-code':
      case 'strike':
      case 'link':
      case 'highlight':
      case 'clear-format':
        if (!typing) void runInline(cmd as InlineCommand)
        break
      case 'insert-image':
        pickImage()
        break
      case 'print':
        void printDocument()
        break
      case 'export-docx':
        void doExport('docx')
        break
      case 'pick-notes-root':
        void chooseLibrary()
        break
      case 'about':
        void showAbout()
        break
      case 'shortcuts':
        showShortcuts(baseCommands)
        break
      case 'look-up':
        void lookUpSelection()
        break
      case 'focus':
        toggleFocusMode()
        break
      case 'typewriter':
        toggleTypewriterMode()
        break
      case 'zen':
        toggleZenMode()
        break
      case 'read-only':
        void setReadOnly(!readOnly)
        break
      case 'fullscreen':
        void toggleFullscreen()
        break
      case 'split':
        void toggleSplitPreview()
        break
      case 'zoom-in':
        void applyZoom(viewZoom + 0.1)
        break
      case 'zoom-out':
        void applyZoom(viewZoom - 0.1)
        break
      case 'zoom-reset':
        void applyZoom(1)
        break
      case 'export':
        void openExport()
        break
      case 'quick-export':
        void doExport(configState.prefs.exportFormat)
        break
      case 'source':
        void toggleSourceMode()
        break
      case 'library':
        setSidebarTab('files')
        library.focusActive()
        break
      case 'sidebar':
        toggleSidebar()
        break
      case 'reading-settings':
        toggleReadingPanel()
        break
      case 'mindmap':
        void openMindmap()
        break
      case 'present':
        void openPresent()
        break
      case 'app-settings':
        void openSettings()
        break
      case 'command-palette':
        openCommandPalette()
        break
      case 'history':
        void openHistory()
        break
      case 'sync':
        void syncCurrent()
        break
      case 'sync-root':
        void syncRoot()
        break
      case 'trash':
        trashPanel.get().show()
        break
      case 'trash-file':
        void trashCurrentFile()
        break
      case 'default':
        void setDefaultApp()
        break
      default:
        break
    }
  }
  moreMenu.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cmd]')
    if (!btn) return
    setMenu(false, true)
    runCmd(btn.dataset.cmd)
  })
  // 原生菜单栏（Rust 侧）：点条目或按加速键 → 发事件 → 走同一套分发。
  void listen<string>('menu-cmd', (event) => {
    const id = event.payload
    if (id === 'recent-empty') return
    if (id.startsWith('recent-')) {
      if (modalLayerOpen() || proxy.ime.isComposing || editorState.srcComposing) return
      const n = Number(id.slice('recent-'.length))
      if (Number.isFinite(n)) openRecentDocument(n)
      return
    }
    runCmd(id)
  })
  document.addEventListener('click', (e) => {
    const target = e.target as Node
    if (!moreMenu.hidden && !moreMenu.contains(target) && !moreBtn.contains(target)) setMenu(false)
  }, true)
  document.addEventListener('click', (e) => {
    if (!readingPanel.visible || readingDocked) return
    const target = e.target as Node
    if (readingPanel.get().el.contains(target)) return
    const elTarget = e.target as HTMLElement
    if (elTarget.closest('#icon-reading') || elTarget.closest('#more-menu')) return
    closeReadingPanel()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (e.isComposing || e.keyCode === 229) return
    if (!moreMenu.hidden) return setMenu(false, true)
    if (!toolsBar.hidden) {
      toolsBar.hidden = true
      return
    }
    document.querySelector('.lib-ctx-menu')?.remove()
    setMenu(false)
    if (slashMenu.open) slashMenu.hide()
    else if (wikilinkMenu.open) wikilinkMenu.hide()
    else if (mindmapView.visible || presentView.visible) closeModeViews()
    else if (commandPalette.visible) commandPalette.get().close()
    else if (exportPanel.visible) exportPanel.get().close()
    else if (searchPanel.visible) closeSearchPanel()
    else if (historyPanel.visible) historyPanel.get().close()
    else if (trashPanel.visible) trashPanel.get().close()
    else if (readingPanel.visible) closeReadingPanel()
    else if (settingsPanel.visible) settingsPanel.get().requestClose()
    else if (zenMode) toggleZenMode(false)
    else if (outlinePanel.visible) setOutline(false)
    else if (fullscreen) void toggleFullscreen()
    else if (editorState.wholeDoc) void exitWholeSelection()
  })
}
