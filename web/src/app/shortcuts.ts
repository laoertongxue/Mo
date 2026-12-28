import { readCommands, readTyporaShortcuts, recordCommand } from '../command-preferences'
import { modalStack } from '../ui/modal'
import { selection, editorState } from '../editor/session'
import { proxy } from '../editor/instance'
import { presentView, mindmapView } from '../library/sidebar'
import { closeModeViews, openPresent, openMindmap } from './views'
import {
  toggleFocusMode,
  toggleTypewriterMode,
  toggleFullscreen,
  applyFocusMark,
  viewZoom,
  applyZoom,
  readOnly,
  toggleZenMode,
} from '../editor/modes'
import { drawSpan } from '../editor/selection'
import { isEnterKey } from '../ime'
import { content, srcMode } from './dom'
import { handleEnter } from '../editor/keyboard'
import {
  textEntryFocused,
  modalLayerOpen,
  editorFocused,
  focusInForeignField,
  hasEditorSelection,
} from '../editor/focus'
import { baseCommands, openCommandPalette } from './palette'
import { applyTyporaShortcuts } from './help'
import { reportFailure } from './status'
import { runInline, handleFormatChord } from '../editor/formatting'
import { saveAll, doSaveAs, doSave } from '../documents/save'
import { doOpen } from '../documents/files'
import { newDoc } from '../documents/open'
import { docState } from '../documents/session'
import { await_closeTab } from '../documents/lifecycle'
import { openSearch } from '../editor/search'
import { selectAll } from '../editor/select-all'
import { copyMarkdown, copyRendered, cutSelection } from '../editor/clipboard'
import { toggleMode } from './sidebar'
import { toggleSourceMode, toggleSplitPreview } from '../editor/source'
import { openSettings } from '../settings/controller'
import { runBlockCommand } from '../editor/paragraphs'
import type { BlockCommand } from '../paragraph'
import { isMac, navigationCommand } from '../shortcuts'
export { paintShortcutChrome } from '../shortcuts'

export function wireShortcuts() {
  if (readTyporaShortcuts()) {
    void applyTyporaShortcuts(true).catch(() => reportFailure('无法切换原生菜单，本次沿用墨的默认快捷键'))
  }
  // 捕获阶段先于编辑代理。只拦截用户明确分配的组合，忽略组字、弹窗和其他输入框。
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !e.shiftKey || !(e.ctrlKey || e.metaKey) || !/^Key[A-Z]$/.test(e.code)) return
    if (e.metaKey !== isMac() || e.ctrlKey !== !isMac() || e.getModifierState('AltGraph')) return
    if (e.isComposing || e.keyCode === 229 || proxy.ime.isComposing || editorState.srcComposing) return
    if (modalStack.length || modalLayerOpen() || textEntryFocused() || readOnly) return
    const key = 'CmdOrCtrl+' + (e.altKey ? 'Alt+' : '') + 'Shift+' + e.code.slice(3)
    const { keys } = readCommands(baseCommands)
    const command = baseCommands.find(c => keys[c.id] === key)
    if (!command) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.repeat) return
    recordCommand(baseCommands, command.id)
    command.run()
  }, true)
  // F5 演示、F8 专注、F9 打字机、F11 全屏。
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || modalStack.length || textEntryFocused()) return
    if (modalLayerOpen() && !(e.key === 'F5' && presentView.visible)) return
    if (e.repeat && (e.key === 'F8' || e.key === 'F9')) {
      e.preventDefault()
      return
    }
    if (e.key === 'F5') {
      e.preventDefault()
      if (presentView.visible) closeModeViews()
      else void openPresent()
    } else if (e.key === 'F8') {
      e.preventDefault()
      toggleFocusMode()
    } else if (e.key === 'F9') {
      e.preventDefault()
      toggleTypewriterMode()
    } else if (e.key === 'F11') {
      e.preventDefault()
      void toggleFullscreen()
    }
  })

  // 虚拟滚动会重挂块 → 新挂的块也得标一次专注；启动时的缩放也在这里恢复。
  // 只看 #content 的直接子节点（块挂载）；零宽探针在块内部，不会进这里。
  const contentEl = document.getElementById('content')
  if (contentEl) {
    new MutationObserver(() => {
      applyFocusMark()
      if (selection.spanSel) void drawSpan()
    }).observe(contentEl, { childList: true })
  }
  if (viewZoom !== 1) void applyZoom(viewZoom)

  // Enter 文档级兜底：焦点偶尔不在 1px proxy 上时，textarea 监听收不到 Return。
  // 焦点已在 proxy 时绝不再处理——否则会与 textarea keydown 各插一次 `\n\n`。
  document.addEventListener(
    'keydown',
    (e) => {
      if (!isEnterKey(e) || e.ctrlKey || e.metaKey || e.altKey) return
      if (editorState.viewMode === 'source' || readOnly || proxy.ime.isComposing) return
      const ae = document.activeElement as HTMLElement | null
      if (ae === proxy.ta) return
      if (ae) {
        const tag = ae.tagName
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
        if (ae.isContentEditable) return
        if (!content.contains(ae) && ae !== document.body && ae !== document.documentElement) return
      }
      proxy.ta.focus({ preventScroll: true })
      if (handleEnter(e.shiftKey)) e.preventDefault()
    },
    true,
  )

  // 保存/打开的快捷键放**文档级**：代理 textarea 未必有焦点（刚打开文件时），
  // 而这两个键又不需要光标位置。Ctrl+Z/Y 仍然只在 textarea 上（要作用于编辑历史）。
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return
    // 输入框/对话框/设置页里的按键先交给控件本身：否则 ⌘A/⌘W/⌘N/⌘Z 等会误作用正文或关闭标签。
    if (textEntryFocused() || modalLayerOpen()) return
    // IME 组字中不抢格式/保存/查找等命令（见 onKey 同守卫）。
    if (proxy.ime.isComposing) return
    const k = e.key.toLowerCase()
    if (editorState.srcComposing || e.isComposing) return
    const command = navigationCommand(e)
    if (command) {
      if (e.defaultPrevented || e.keyCode === 229 || modalStack.length) return
      e.preventDefault()
      if (!e.repeat) baseCommands.find(c => c.id === command)?.run()
      return
    }
    if (k === 'k' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      if (editorFocused()) void runInline('link')
      else openCommandPalette()
      return
    }
    if (k === 'p' && e.shiftKey && !e.altKey) {
      e.preventDefault()
      openCommandPalette()
      return
    }
    if (editorFocused() && handleFormatChord(e)) {
      e.preventDefault()
      return
    }
    if (k === 's') {
      e.preventDefault()
      if (e.altKey) void saveAll()
      else void (e.shiftKey ? doSaveAs() : doSave())
      return
    }
    if (k === 'o' && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      void doOpen()
      return
    }
    if (k === 'n' && !e.shiftKey) {
      e.preventDefault()
      void newDoc()
      return
    }
    if (k === 'w') {
      e.preventDefault()
      if (docState.curId) await_closeTab(docState.curId)
      return
    }
    if (k === 'f' && !e.shiftKey) {
      e.preventDefault()
      void openSearch()
      return
    }
    if (k === 'a' && !e.shiftKey) {
      // 源码/分栏源码窗聚焦时 ⌘A 是 textarea 原生全选；不能抢成 WYSIWYG 的整篇 wholeDoc 选择
      // （否则选不中源码、还会把隐藏的 WYSIWYG 代理/选区带置成 wholeDoc 状态）。
      if (document.activeElement === srcMode) return
      e.preventDefault()
      void selectAll()
      return
    }
    if (k === 'c' && e.shiftKey && !e.altKey) {
      if (focusInForeignField()) return
      e.preventDefault()
      void copyMarkdown()
      return
    }
    if (k === 'c' && !e.shiftKey) {
      if (focusInForeignField()) return
      e.preventDefault()
      void copyRendered()
      return
    }
    if (k === 'x' && !e.shiftKey && !e.altKey) {
      if (focusInForeignField()) return
      if (!hasEditorSelection()) return
      e.preventDefault()
      void cutSelection()
      return
    }
    if (k === 'v' && !e.shiftKey && !e.altKey) {
      if (focusInForeignField()) return
      // 让系统派发可信 paste，避免 WKWebView 拒绝 JS 异步读取剪贴板。
      if (document.activeElement !== proxy.ta && document.activeElement !== srcMode) {
        if (editorState.viewMode === 'source') srcMode.focus()
        else proxy.ta.focus({ preventScroll: true })
      }
      return
    }
    if (k === 'm' && e.shiftKey) {
      e.preventDefault()
      toggleMode()
      return
    }
    if ((k === 'e' || k === '/') && !e.shiftKey && !e.altKey) {
      if (focusInForeignField()) return
      e.preventDefault()
      void toggleSourceMode()
      return
    }
    if (k === '/' && e.altKey) {
      e.preventDefault()
      void toggleSplitPreview()
      return
    }
    if (k === 'm' && e.altKey) {
      e.preventDefault()
      if (mindmapView.visible) closeModeViews()
      else void openMindmap()
      return
    }
    if (k === 'enter' && e.shiftKey) {
      e.preventDefault()
      if (!e.repeat) toggleZenMode()
      return
    }
    if (k === ',') {
      e.preventDefault()
      void openSettings()
      return
    }
    // 视图缩放：Ctrl+= / Ctrl+- 调，Ctrl+Alt+0 回 100%（Ctrl+0..6 已经是段落命令）。
    if (k === '=' || k === '+') {
      e.preventDefault()
      void applyZoom(viewZoom + 0.1)
      return
    }
    if (k === '-') {
      e.preventDefault()
      void applyZoom(viewZoom - 0.1)
      return
    }
    if (k === '0' && e.altKey) {
      e.preventDefault()
      void applyZoom(1)
      return
    }
    // Ctrl+0..6 = 段落命令（Typora 的习惯）：0 → 正文，1..6 → 标题
    if (!e.shiftKey && /^[0-6]$/.test(k)) {
      e.preventDefault()
      void runBlockCommand(k === '0' ? 'p' : (`h${k}` as BlockCommand))
      return
    }
  })
}
