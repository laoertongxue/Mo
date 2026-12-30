import { orderedCommands } from '../command-preferences'
import { lazyPanel } from '../ui/lazy-panel'
import { cur, docState, tabs } from '../documents/session'
import { editTail, editorState, selection } from '../editor/session'
import { invoke } from '@tauri-apps/api/core'
import type { OutlineItem } from './types'
import { type CommandItem, createCommandPalette } from '../ui'
import { normToRaw, rawToNorm } from '../proxy'
import { proxy } from '../editor/instance'
import { scroller, srcMode } from './dom'
import { caretRect } from '../caret'
import { sourceOf } from '../editor/block-source'
import { sourceState, toggleSourceMode, toggleSplitPreview } from '../editor/source'
import { revealSourceOffset, changeTextSize, tidyDocument, insertDiagram } from '../editor/writing-actions'
import { jumpTo, openSearch } from '../editor/search'
import { renderStats, reportFailure } from './status'
import { navigationKeys, shortcutLabel } from '../shortcuts'
import { phonePreview, showCard } from '../export/preview'
import { diagrams } from '../writing'
import { openSettings } from '../settings/controller'
import { openReadingPanel } from '../settings/reading-panel'
import { BLOCK_COMMANDS } from '../paragraph'
import { runBlockCommand } from '../editor/paragraphs'
import { insertFootnote, insertToc } from '../editor/insert'
import { checkUpdates } from './updates'
import { toggleSidebar, setSidebarTab } from './sidebar'
import { library, openShelfDoc } from '../library/sidebar'
import { newDoc, openDoc } from '../documents/open'
import {
  doOpen,
  revealInFinder,
  copyDocPath,
  renameCurrentDoc,
  toggleStatusbar,
  showWordCount,
} from '../documents/files'
import { doSave, doSaveAs, saveAll } from '../documents/save'
import { await_closeTab, tabTitle } from '../documents/lifecycle'
import { showShortcuts, showAbout } from './help'
import { openHistory, trashPanel, trashCurrentFile, pathLabel } from '../documents/history'
import { syncCurrent, syncRoot } from '../sync/documents'
import { openExport, doExport, printDocument } from '../export/document'
import { configState } from '../settings/preferences'
import { copyPlainText, copyHtml, copyMarkdown, pickImage } from '../editor/clipboard'
import { INLINE_ITEMS } from '../editor/commands'
import { runInline } from '../editor/formatting'
import { toggleOutline } from '../library/outline'
import {
  toggleFocusMode,
  toggleTypewriterMode,
  toggleZenMode,
  setReadOnly,
  readOnly,
  toggleFullscreen,
  applyZoom,
  viewZoom,
} from '../editor/modes'
import { openMindmap, openPresent } from './views'
import { reopenClosedTab, setDefaultApp } from './desktop'
import { chooseLibrary, updateWelcome } from './welcome'
import { gotoTab } from '../documents/tabs'

let paletteEpoch = 0

/** 只滚动视口，保留原选区及其方向。跨块选择跟随活动端。 */
export async function scrollToSelection() {
  const t = cur()
  if (!t) return
  const { viewMode, v } = editorState
  if (viewMode === 'source' || (viewMode === 'split' && editorState.splitLastSource)) {
    if (srcMode.pages?.active) {
      const r = srcMode.pages.selection()
      await srcMode.pages.select(r.start,r.end,r.direction)
      return
    }
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = srcMode
    try {
      revealSourceOffset(direction === 'backward' ? start : end)
    } finally {
      srcMode.setSelectionRange(start, end, direction)
    }
    return
  }
  if (editorState.wholeDoc) return v.scrollTo(0)
  const span = selection.spanSel
  const block = span?.fBlock ?? editorState.activeBlock
  if (block < 0) return renderStats('请先在正文中定位光标')
  const rev = t.rev
  const raw = await sourceOf(block, t.id)
  const current = () => t === cur() && rev === t.rev && viewMode === editorState.viewMode &&
    span === selection.spanSel && block === (span?.fBlock ?? editorState.activeBlock)
  if (raw === null || !current()) return
  if (!v.nodeAt(block)) await v.scrollToBlock(block)
  if (!current()) return
  const node = v.nodeAt(block)
  if (!node) return
  const ta = proxy.ta
  const focus = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd
  const offset = span?.fRaw ?? (ta.selectionStart === ta.selectionEnd ? editorState.caretRaw : normToRaw(raw, focus))
  const rect = caretRect(node, raw, offset, false) ?? node.getBoundingClientRect()
  scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.4
}

export async function openNavigator() {
  const t = cur()
  if (!t) return
  const epoch = ++paletteEpoch
  const tab = t.id
  await editTail.get(tab)
  const rev = t.rev
  const items = await invoke<OutlineItem[]>('outline_document', { tab })
  if (t !== cur() || rev !== t.rev) return
  const entries: CommandItem[] = []
  function entry(block: number, offset: number, text: string, hint: string) {
    entries.push({
      id: 'jump-' + block,
      group: items.length ? '章节' : '段落',
      label: text,
      hint,
      run: () => {
        if (t !== cur() || rev !== t?.rev) return
        if (editorState.viewMode === 'source') {
          if (srcMode.pages?.active) {
            void srcMode.pages.select(offset)
            return
          }
          const pos = rawToNorm(sourceState.srcRaw, offset)
          revealSourceOffset(pos)
        } else void jumpTo(block, offset)
      },
    })
  }
  for (const item of items) entry(item.block, item.u16_start, item.text, 'H' + item.level)
  if (!items.length) {
    const raw = await invoke<string>('get_document_text', { tab })
    if (cur() !== t) return
    for (let i = 0; i < editorState.v.metaCount(); i++) {
      const m = editorState.v.metaAt(i)!
      const text = raw
        .slice(m.u16_start, Math.min(m.u16_start + 80, editorState.v.metaAt(i + 1)?.u16_start ?? raw.length))
        .trim()
      if (text) entry(i, m.u16_start, text, '第 ' + m.start_line + ' 行')
    }
  }
  if (cur() !== t || epoch !== paletteEpoch || t.rev !== rev) return
  if (!entries.length) return renderStats('还没有可跳转的段落')
  commandPalette.get().setCommands(entries)
  commandPalette.get().open('快速跳转', items.length ? '搜索章节标题' : '搜索段首文字')
}

export const baseCommands: CommandItem[] = [
  {
    id: 'body-larger',
    group: '写作',
    label: '放大正文字号',
    hint: shortcutLabel('CmdOrCtrl+滚轮 ↑'),
    run: () => changeTextSize(1),
  },
  {
    id: 'body-smaller',
    group: '写作',
    label: '缩小正文字号',
    hint: shortcutLabel('CmdOrCtrl+滚轮 ↓'),
    run: () => changeTextSize(-1),
  },
  { id: 'body-reset', group: '写作', label: '恢复默认正文字号', run: () => changeTextSize(0) },
  {
    id: 'navigate',
    group: '写作',
    label: '快速跳转到章节或段落',
    get hint() { return shortcutLabel(navigationKeys.navigate) },
    run: () => void openNavigator(),
  },
  {
    id: 'scroll-selection',
    group: '编辑',
    label: '滚动到选区或光标',
    get hint() { return shortcutLabel(navigationKeys['scroll-selection']) },
    run: () => void scrollToSelection().catch(() => renderStats('暂时无法定位选区')),
  },
  {
    id: 'tidy',
    group: '写作',
    label: '整理中文排版…',
    run: () => void tidyDocument(),
  },
  { id: 'phone-preview', group: '写作', label: '手机预览 · 375 px', run: () => void phonePreview() },
  { id: 'quote-card', group: '写作', label: '选区生成摘录卡', run: () => void showCard() },
  ...diagrams.map((d) => ({
    id: d.cmd,
    group: '图表',
    label: '插入' + d.label,
    run: () => void insertDiagram(d.text),
  })),
  {
    id: 'app-settings',
    group: '帮助',
    label: '设置…',
    hint: shortcutLabel('CmdOrCtrl+,'),
    run: () => void openSettings(),
  },
  {
    id: 'command-palette',
    group: '帮助',
    label: '命令面板',
    hint: shortcutLabel('CmdOrCtrl+Shift+P'),
    run: () => openCommandPalette(),
  },
  { id: 'reading-settings', group: '视图', label: '阅读设置…', run: openReadingPanel },
  // 段落块命令与原生「段落」菜单 / 右键菜单共用 BLOCK_COMMANDS 同一份 id、标签与加速键。
  ...BLOCK_COMMANDS.map((c) => ({
    id: c.cmd,
    group: '段落',
    label: c.label,
    hint: c.accel ? shortcutLabel(c.accel) : undefined,
    run: () => void runBlockCommand(c.cmd),
  })),
  { id: 'footnote', group: '段落', label: '插入脚注', run: () => void insertFootnote() },
  { id: 'toc', group: '段落', label: '插入目录', run: () => void insertToc() },
  { id: 'check-update', group: '帮助', label: '检查更新', run: () => void checkUpdates(true) },
  {
    id: 'sidebar',
    group: '视图',
    label: '显示 / 隐藏书架',
    hint: shortcutLabel('CmdOrCtrl+Shift+M'),
    run: toggleSidebar,
  },
  {
    id: 'library',
    group: '视图',
    label: '笔记库',
    run: () => {
      setSidebarTab('files')
      library.focusActive()
    },
  },
  { id: 'new', group: '文件', label: '新建未命名文档', hint: shortcutLabel('CmdOrCtrl+N'), run: () => void newDoc() },
  { id: 'open', group: '文件', label: '打开文档', hint: shortcutLabel('CmdOrCtrl+O'), run: () => void doOpen() },
  {
    id: 'quick-open',
    group: '文件',
    label: '快速打开文件',
    get hint() { return shortcutLabel(navigationKeys['quick-open']) },
    run: () => openCommandPalette(true),
  },
  { id: 'save', group: '文件', label: '保存', hint: shortcutLabel('CmdOrCtrl+S'), run: () => void doSave() },
  {
    id: 'save-as',
    group: '文件',
    label: '另存为',
    hint: shortcutLabel('CmdOrCtrl+Shift+S'),
    run: () => void doSaveAs(),
  },
  {
    id: 'save-all',
    group: '文件',
    label: '保存所有',
    hint: shortcutLabel('CmdOrCtrl+Alt+S'),
    run: () => void saveAll(),
  },
  {
    id: 'reopen-tab',
    group: '文件',
    label: '重开最近关闭的标签',
    hint: shortcutLabel('CmdOrCtrl+Shift+T'),
    run: () => void reopenClosedTab(),
  },
  {
    id: 'close-tab',
    group: '文件',
    label: '关闭标签',
    hint: shortcutLabel('CmdOrCtrl+W'),
    run: () => {
      if (docState.curId) await_closeTab(docState.curId)
    },
  },
  { id: 'reveal-in-finder', group: '文件', label: '在访达中显示', run: () => void revealInFinder() },
  { id: 'copy-path', group: '文件', label: '复制路径', run: () => void copyDocPath() },
  { id: 'rename', group: '文件', label: '重命名…', run: () => void renameCurrentDoc() },
  { id: 'edit-tags', group: '文件', label: '编辑标签…', run: () => void openSettings('tags') },
  { id: 'history', group: '文件', label: '版本历史', run: () => void openHistory() },
  { id: 'trash', group: '文件', label: '回收站', run: () => trashPanel.get().show() },
  { id: 'sync', group: '文件', label: '同步当前文档', run: () => void syncCurrent() },
  { id: 'sync-root', group: '文件', label: '同步指定文件夹…', run: () => void syncRoot() },
  { id: 'trash-file', group: '文件', label: '移入回收站', run: () => void trashCurrentFile() },
  { id: 'export', group: '文件', label: '导出…', run: () => void openExport() },
  {
    id: 'quick-export',
    group: '文件',
    label: '按默认格式导出',
    run: () => void doExport(configState.prefs.exportFormat),
  },
  { id: 'export-docx', group: '文件', label: '导出 Word…', run: () => void doExport('docx') },
  { id: 'print', group: '文件', label: '打印…', run: () => void printDocument() },
  { id: 'pick-notes-root', group: '文件', label: '选择笔记库文件夹…', run: () => void chooseLibrary() },
  { id: 'copy-plain', group: '格式', label: '复制为纯文本', run: () => void copyPlainText() },
  { id: 'copy-html', group: '格式', label: '复制为 HTML', run: () => void copyHtml() },
  {
    id: 'copy-markdown',
    group: '格式',
    label: '复制为 Markdown',
    hint: shortcutLabel('CmdOrCtrl+Shift+C'),
    run: () => void copyMarkdown(),
  },
  ...INLINE_ITEMS.map((c) => ({
    id: c.cmd,
    group: '格式',
    label: c.label,
    hint: c.accel ? shortcutLabel(c.accel) : undefined,
    run: () => void runInline(c.cmd),
  })),
  { id: 'insert-image', group: '格式', label: '插入图片…', run: () => pickImage() },
  {
    id: 'find',
    group: '编辑',
    label: '查找 / 替换',
    hint: shortcutLabel('CmdOrCtrl+F'),
    run: () => void openSearch(),
  },
  {
    id: 'source',
    group: '视图',
    label: '切换源码模式',
    hint: shortcutLabel('CmdOrCtrl+/'),
    run: () => void toggleSourceMode(),
  },
  {
    id: 'split',
    group: '视图',
    label: '分栏预览',
    hint: shortcutLabel('CmdOrCtrl+Alt+/'),
    run: () => void toggleSplitPreview(),
  },
  {
    id: 'outline',
    group: '视图',
    label: '大纲',
    get hint() { return shortcutLabel(navigationKeys.outline) },
    run: () => void toggleOutline(),
  },
  { id: 'focus', group: '视图', label: '专注模式', hint: 'F8', run: toggleFocusMode },
  { id: 'typewriter', group: '视图', label: '打字机模式', hint: 'F9', run: toggleTypewriterMode },
  {
    id: 'zen',
    group: '视图',
    label: '禅模式',
    hint: shortcutLabel('CmdOrCtrl+Shift+Enter'),
    run: () => toggleZenMode(),
  },
  {
    id: 'mindmap',
    group: '视图',
    label: '思维导图',
    hint: shortcutLabel('CmdOrCtrl+Alt+M'),
    run: () => void openMindmap(),
  },
  { id: 'present', group: '视图', label: '演示模式', hint: 'F5', run: () => void openPresent() },
  { id: 'toggle-statusbar', group: '视图', label: '显示 / 隐藏状态栏', run: toggleStatusbar },
  { id: 'word-count', group: '视图', label: '字数统计', run: showWordCount },
  { id: 'read-only', group: '视图', label: '只读模式', run: () => void setReadOnly(!readOnly) },
  { id: 'fullscreen', group: '视图', label: '全屏', hint: 'F11', run: () => void toggleFullscreen() },
  {
    id: 'zoom-in',
    group: '视图',
    label: '放大',
    hint: shortcutLabel('CmdOrCtrl+='),
    run: () => void applyZoom(viewZoom + 0.1),
  },
  {
    id: 'zoom-out',
    group: '视图',
    label: '缩小',
    hint: shortcutLabel('CmdOrCtrl+-'),
    run: () => void applyZoom(viewZoom - 0.1),
  },
  {
    id: 'zoom-reset',
    group: '视图',
    label: '实际大小（100%）',
    hint: shortcutLabel('CmdOrCtrl+Alt+0'),
    run: () => void applyZoom(1),
  },
  { id: 'default', group: '帮助', label: '设为默认 Markdown 编辑器', run: () => void setDefaultApp() },
  { id: 'shortcuts', group: '帮助', label: '快捷键', run: () => showShortcuts(baseCommands) },
  { id: 'about', group: '帮助', label: '关于墨', run: () => void showAbout() },
]

export const commandPalette = lazyPanel(() => createCommandPalette(baseCommands))

function openSettingsCategory(category: string): void {
  void openSettings(category)
}

export function openRecentDocument(index: number): void {
  if (!configState.prefs.recordRecent) return
  void (async () => {
    try {
      const path = await invoke<string | null>('claim_recent', { index })
      if (!path) return
      await openDoc(path, true)
      updateWelcome(true)
    } catch (e) {
      // 打不开不等于文件不在：保留 recent 条目，用户可重试/自行处理，不静默删历史。
      reportFailure(`打不开：${String(e).replace(/^Error:\s*/, '')}`)
    }
  })()
}

export function openCommandPalette(filesOnly = false): void {
  const epoch = ++paletteEpoch
  const title = commandPalette.get().el.querySelector('.command-title')
  if (title && !filesOnly) title.textContent = `命令面板 · ${shortcutLabel('CmdOrCtrl+Shift+P')}`
  const staticAndContext: CommandItem[] = filesOnly ? [] : orderedCommands(baseCommands)
  const shown = filesOnly ? new Set<string>() : null

  for (const t of tabs) {
    if (filesOnly && !t.path) continue
    shown?.add(t.path)
    staticAndContext.push({
      id: `tab-${t.id}`,
      group: '切换标签',
      label: tabTitle(t) + (t.dirty ? ' •' : ''),
      hint: t.path ? (filesOnly ? t.path : pathLabel(t.path)) : '未保存',
      filePath: filesOnly ? t.path : undefined,
      run: () => void gotoTab(t.id),
    })
  }

  // 空查询只预览前 40 项。输入后再搜索书架其余笔记，避免打开面板时为全库创建命令。
  const notes = library.getNotes()
  const noteCommand = (note: typeof notes[number]): CommandItem => ({
    id: `note-${note.path}`,
    group: '笔记库文件',
    label: filesOnly ? note.title || pathLabel(note.path) : `文件：${note.title || pathLabel(note.path)}`,
    hint: note.path,
    filePath: note.path,
    run: () => {
      if (library.getNotes() === notes || library.findByPath(note.path)) openShelfDoc(note.path)
      else renderStats('笔记库已更新，请重新搜索')
    },
  })
  const previewCount = 40
  for (const note of notes.slice(0, previewCount)) {
    if (shown?.has(note.path)) continue
    shown?.add(note.path)
    staticAndContext.push(noteCommand(note))
  }
  const moreNotes = (query: string) => {
    const matches: CommandItem[] = []
    if (library.getNotes() !== notes) return matches
    for (let i = previewCount; i < notes.length; i++) {
      const note = notes[i]!
      if (shown?.has(note.path)) continue
      if (`笔记库文件 文件：${note.title} ${note.path}`.toLowerCase().includes(query)) matches.push(noteCommand(note))
    }
    return matches
  }

  if (configState.prefs.recordRecent && !configState.settings.recent_hidden) {
    configState.settings.recent.slice(0, filesOnly ? 20 : 12).forEach((path, index) => {
      if (shown?.has(path)) return
      shown?.add(path)
      staticAndContext.push({
        id: `recent-${index}`,
        group: '最近打开',
        label: filesOnly ? pathLabel(path) : `打开最近：${pathLabel(path)}`,
        hint: path,
        filePath: path,
        run: () => openRecentDocument(index),
      })
    })
  }

  if (filesOnly) {
    staticAndContext.push({ id: 'open', group: '文件', label: '选择其他文件…', run: () => void doOpen() })
    commandPalette.get().setCommands(staticAndContext, moreNotes)
    commandPalette.get().open('快速打开文件', '搜索已打开的文件、笔记库或最近文件')
    return
  }

  for (const [category, label] of [
    ['general', '通用'],
    ['appearance', '外观'],
    ['editor', '编辑器'],
    ['images', '图像'],
    ['files', '文件'],
    ['export', '导出'],
  ] as const) {
    staticAndContext.push({
      id: `settings-${category}`,
      group: '设置直达',
      label: `设置：${label}`,
      run: () => openSettingsCategory(category),
    })
  }

  commandPalette.get().setCommands(staticAndContext, moreNotes)
  commandPalette.get().open()

  const t = cur()
  if (!t) return
  const rev = t.rev
  void invoke<OutlineItem[]>('outline_document', { tab: t.id })
    .then((items) => {
      if (!commandPalette.visible || epoch !== paletteEpoch || cur() !== t || t.rev !== rev) return
      const withOutline = [
        ...staticAndContext,
        ...items.map((item) => ({
          id: `outline-${item.block}`,
          group: '当前文档',
          label: `跳转：${item.text}`,
          hint: `H${item.level}`,
          run: () => {
            if (cur() !== t || t.rev !== rev) return
            if (editorState.viewMode === 'source' && srcMode.pages?.active) void srcMode.pages.select(item.u16_start)
            else if (editorState.viewMode === 'source') revealSourceOffset(rawToNorm(sourceState.srcRaw, item.u16_start))
            else void jumpTo(item.block, item.u16_start)
          },
        })),
      ]
      commandPalette.get().setCommands(withOutline, moreNotes)
    })
    .catch(() => {
      /* 大纲失败不影响命令面板 */
    })
}
