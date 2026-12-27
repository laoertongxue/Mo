import { lazyPanel } from '../ui/lazy-panel'
import { fillWelcomeRecent, applyPrefs, applyDocTags, refreshLibrary } from '../app/actions'
import { applyAutosave } from '../documents/drafts'
import { maybeStartupNotices } from '../app/updates'
import { createSettingsPage, type Settings } from '../ui'
import { configState, savePrefs, applyPaper } from './preferences'
import { cur, docState } from '../documents/session'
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
import { prepareSettingsForSave } from '../shell-flow'
import { clearClosedTabs } from '../command-preferences'
import { refreshBacklinks } from '../library/backlinks'

let tagTarget: { id: string; rev: number } | null = null

export const settingsPanel = lazyPanel(() => createSettingsPage({
  onSave: saveSettings,
  getPrefs: () => configState.prefs,
  onPrefsChange: (p) => {
    configState.prefs = { ...p, recordRecent: configState.prefs.recordRecent }
    applyPaper()
    applyPrefs()
  },
  onAbandon: (s, p, reading) => {
    const recent = configState.settings.recent
    Object.assign(configState.settings, s)
    configState.settings.recent = recent
    configState.prefs = { ...p }
    applyPaper()
    const t = cur()
    if (t) {
      t.reading = { ...reading }
      rememberReading(t.path, t.reading)
      applyReading(t.reading)
    }
    applySettings()
    applyPrefs()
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
  onGetReading: () => cur()?.reading ?? readingDefaults(),
  onSetReading: (r) => {
    const t = cur()
    if (!t) return
    t.reading = { ...r }
    rememberReading(t.path, t.reading)
    applyReading(t.reading)
    updateDocInfo()
  },
}))

export async function openSettings(category?: string) {
  closeReadingPanel()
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
    sessionStorage.removeItem('md-path')
  }
  if (cleared || prev.recent_hidden !== s.recent_hidden) {
    await invoke('refresh_app_menu').catch(() => reportFailure('最近记录已保存，菜单将在重启后刷新'))
  }
  configState.prefs.recordRecent = !s.recent_hidden
  settingsPanel.get().commitExportPreferences()
  savePrefs()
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
