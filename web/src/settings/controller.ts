import { lazyPanel } from '../ui/lazy-panel'
import { fillWelcomeRecent, applyPrefs, applyDocTags, refreshLibrary } from '../app/actions'
import { applyAutosave } from '../documents/drafts'
import { maybeStartupNotices } from '../app/updates'
import { createSettingsPage, type Settings } from '../ui'
import { configState, savePrefs, applyPaper } from './preferences'
import { cur, docState, tabs } from '../documents/session'
import { rememberReading, applyReading, readingDefaults } from './reading'
import {
  toggleFocusMode,
  toggleTypewriterMode,
  toggleZenMode,
  focusMode,
  typewriterMode,
  zenMode,
} from '../editor/modes'
import { trashPanel } from '../documents/history'
import { testS3Config } from '../s3'
import { invoke } from '@tauri-apps/api/core'
import { cancelVaultSearch } from '../library/search'
import { library } from '../library/sidebar'
import { updateDocInfo, reportFailure, updateCrumb, renderStats } from '../app/status'
import { closeReadingPanel } from './reading-panel'
import { editorState } from '../editor/session'
import { drawCaret } from '../editor/actions'
import { prepareSettingsForSave } from '../shell-flow'
import { clearClosedTabs } from '../command-preferences'
import { forgetPosition } from '../documents/position'
import { refreshBacklinks } from '../library/backlinks'

let tagTarget: { id: string; rev: number } | null = null
// 设置期间即便系统又打开文件，也不能把原文稿的排版应用到新标签。
let readingTarget: ReturnType<typeof cur> = null
let readingChanged = false

export const settingsPanel = lazyPanel(() => createSettingsPage({
  onSave: saveSettings,
  getPrefs: () => configState.prefs,
  onPrefsChange: (p) => {
    const fontChanged = configState.prefs.defaultFont !== p.defaultFont
    const marksChanged = configState.prefs.revealInlineMarks !== p.revealInlineMarks
    configState.prefs = { ...p, recordRecent: configState.prefs.recordRecent }
    const active = cur()
    if (fontChanged && active && !active.reading.fontFamily) applyReading(active.reading)
    applyPaper()
    applyPrefs()
    if (marksChanged && editorState.viewMode !== 'source') drawCaret()
  },
  onAbandon: (s, p, reading) => {
    const marksChanged = configState.prefs.revealInlineMarks !== p.revealInlineMarks
    const recent = configState.settings.recent
    Object.assign(configState.settings, s)
    configState.settings.recent = recent
    configState.prefs = { ...p }
    applyPaper()
    if (readingTarget && readingChanged) readingTarget.reading = { ...reading }
    readingTarget = null
    const active = cur()
    if (active) applyReading(active.reading)
    applySettings()
    applyPrefs()
    if (marksChanged && editorState.viewMode !== 'source') drawCaret()
  },
  onEditorAction: (id) => {
    if (id === 'focus') toggleFocusMode()
    else if (id === 'typewriter') toggleTypewriterMode()
    else toggleZenMode()
  },
  getEditorModes: () => ({ focus: focusMode, typewriter: typewriterMode, zen: zenMode }),
  onOpenTrash: () => trashPanel.get().show(),
  onTestS3: (cfg) => testS3Config(cfg),
  onTestSync: (cfg) => invoke<string>('s3_sync_test', { config: cfg }),
  onPickSyncRoot: () => invoke<string | null>('pick_sync_root'),
  onPickNotesRoot: () => invoke<string | null>('pick_notes_root'),
  onGetDocTags: () => {
    const t = cur()
    tagTarget = t && t.path === docState.docPath ? { id: t.id, rev: t.rev } : null
    if (!docState.docPath || !tagTarget) return null
    const note = library.findByPath(docState.docPath)
    const title = docState.docPath.split(/[\\/]/).pop()?.replace(/\.md$/i, '') || '当前笔记'
    return { path: docState.docPath, title: note?.title || title, tags: note?.tags ? [...note.tags] : [] }
  },
  hasDocument: () => !!readingTarget,
  onGetReading: () => readingTarget?.reading ?? readingDefaults(),
  onSetReading: (r) => {
    const t = readingTarget
    if (!t) return
    t.reading = { ...r }
    readingChanged = true
    if (t !== cur()) return
    applyReading(t.reading)
    updateDocInfo()
  },
}))

export async function openSettings(category?: string) {
  closeReadingPanel()
  if (!settingsPanel.visible) {
    readingTarget = document.getElementById('welcome')?.hidden === false ? null : cur()
    readingChanged = false
  }
  settingsPanel.get().show(configState.settings, category)
  requestAnimationFrame(() => editorState.v?.update())
}

async function saveSettings(s: Settings, docTags: { path: string; tags: string[] } | null = null) {
  const target = tagTarget
  const prev = configState.settings
  configState.settings = prepareSettingsForSave(s, configState.settings)
  const cleared = settingsPanel.get().clearRecent
  if (cleared) configState.settings.recent = []
  if (prev.notes_root !== configState.settings.notes_root) cancelVaultSearch()
  applySettings()
  try {
    await invoke('save_settings', { settings: configState.settings })
  } catch (e) {
    // 落盘失败时回滚内存，避免界面显示新设置、重启却回退。
    configState.settings = prev
    applySettings()
    reportFailure(`保存设置失败：${String(e).replace(/^Error:\s*/, '')}`)
    return
  }
  let tagFailure = ''
  if (docTags) {
    try {
      await applyDocTags(docTags.path, docTags.tags, target)
    } catch (e) {
      tagFailure = String(e).replace(/^Error:\s*/, '') || '请检查文档与笔记库'
    }
  }
  if (cleared || s.recent_hidden) {
    clearClosedTabs()
    if (cleared) forgetPosition()
    sessionStorage.removeItem('md-path')
  }
  if (cleared || prev.recent_hidden !== s.recent_hidden) {
    await invoke('refresh_app_menu').catch(() => reportFailure('最近记录已保存，菜单将在重启后刷新'))
  }
  configState.prefs.recordRecent = !s.recent_hidden
  settingsPanel.get().commitExportPreferences()
  if (readingTarget && readingChanged && tabs.includes(readingTarget)) {
    rememberReading(readingTarget.path, readingTarget.reading)
  }
  readingTarget = null
  const oldImagePolicy = localStorage.getItem('md-network-images') || 'ask'
  savePrefs()
  if (configState.prefs.networkImages !== oldImagePolicy) void editorState.v.refreshMounted()
  if (cleared || prev.recent_hidden !== s.recent_hidden) void fillWelcomeRecent()
  settingsPanel.get().close()
  await refreshLibrary()
  updateCrumb()
  if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
  requestAnimationFrame(() => editorState.v?.update())
  if (tagFailure) reportFailure(`设置已保存，标签未完整更新：${tagFailure}`)
  else renderStats(docTags ? '设置已保存；标签改动已写入文档，保存后随文件带走（可撤销）' : '设置已保存')
  updateDocInfo()
}

/** 应用设置到界面（自动保存等）。阅读字号/版心由当前文档的 reading 控制。 */
export function applySettings() {
  applyAutosave()
  maybeStartupNotices()
}
