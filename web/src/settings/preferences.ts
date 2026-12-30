import type { SettingsPrefs, Settings } from '../ui'
import { columnWidths, defaultMeasure } from './typography'
import { paperPreference, resolvePaper } from './paper'
import { loadDefaultFont, loadFavoriteFonts } from './fonts'

// --- 前端本地偏好（侧栏 / 版心 / 拼写 / 粘贴上传）-----------------------
const PREF = {
  favoriteFonts: 'md-favorite-fonts',
  defaultFont: 'md-default-font',
  paper: 'md-paper',
  mode: 'md-window-mode',
  col: 'md-col-width',
  spell: 'md-spellcheck',
  upload: 'md-paste-upload',
  outlineOpen: 'md-outline-open',
  sidebar: 'md-show-sidebar',
  sidebarTab: 'md-sidebar-tab',
  sidebarWidth: 'md-sidebar-width',
  export: 'md-export-format',
  startup: 'md-startup',
  recordRecent: 'md-record-recent',
  statusbar: 'md-show-statusbar',
  fold: 'md-fold-marks',
  revealInlineMarks: 'md-reveal-inline-marks',
  brushCursor: 'md-brush-cursor',
}

function loadPrefs(): SettingsPrefs {
  const read = (k: string): string | null => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  }
  const mode = read(PREF.mode)
  const col = Number(read(PREF.col))
  const tab = read(PREF.sidebarTab)
  // 保留以前显式开启的大纲。新用户可在需要时再展开。
  const legacyOutline = tab === 'outline'
  const outlineRaw = read(PREF.outlineOpen)
  const width = Number(read(PREF.sidebarWidth))
  // 普通文件初次只显示正文，已有用户保留原先的选择。
  const sidebarRaw = read(PREF.sidebar)
  const showSidebar = sidebarRaw === null ? mode === 'detailed' : sidebarRaw === '1'
  const startup = read(PREF.startup)
  return {
    favoriteFonts: loadFavoriteFonts(read(PREF.favoriteFonts)),
    defaultFont: loadDefaultFont(read(PREF.defaultFont)),
    paper: paperPreference(read(PREF.paper)),
    mode: showSidebar ? 'detailed' : 'minimal',
    colWidth: columnWidths.includes(col) ? col : defaultMeasure,
    spellcheck: read(PREF.spell) === '1',
    autoUpload: read(PREF.upload) === '1',
    networkImages: read('md-network-images') === 'always' ? 'always' : read('md-network-images') === 'never' ? 'never' : 'ask',
    showOutline: legacyOutline || outlineRaw === '1',
    showSidebar,
    sidebarTab: tab === 'search' || tab === 'files' || tab === 'backlinks' ? tab : 'files',
    sidebarWidth: width >= 220 && width <= 420 ? width : 280,
    exportFormat: (['html', 'pdf', 'png'] as const).includes(read(PREF.export) as 'html' | 'pdf' | 'png')
      ? (read(PREF.export) as 'html' | 'pdf' | 'png')
      : 'html',
    startup: startup === 'blank' ? 'blank' : 'last',
    recordRecent: read(PREF.recordRecent) !== '0',
    showStatusbar: read(PREF.statusbar) !== '0',
    foldMarks: read(PREF.fold) !== '0',
    revealInlineMarks: read(PREF.revealInlineMarks) === '1',
    brushCursor: read(PREF.brushCursor) !== '0',
  }
}

export function savePrefs(): void {
  try {
    if (configState.prefs.favoriteFonts) localStorage.setItem(PREF.favoriteFonts, JSON.stringify(configState.prefs.favoriteFonts))
    localStorage.setItem(PREF.defaultFont, configState.prefs.defaultFont)
    localStorage.setItem(PREF.paper, configState.prefs.paper)
    localStorage.setItem(PREF.mode, configState.prefs.showSidebar ? 'detailed' : 'minimal')
    localStorage.setItem(PREF.col, String(configState.prefs.colWidth))
    localStorage.setItem(PREF.spell, configState.prefs.spellcheck ? '1' : '0')
    localStorage.setItem('md-network-images', configState.prefs.networkImages ?? 'ask')
    localStorage.setItem(PREF.upload, configState.prefs.autoUpload ? '1' : '0')
    localStorage.setItem(PREF.outlineOpen, configState.prefs.showOutline ? '1' : '0')
    localStorage.setItem(PREF.sidebar, configState.prefs.showSidebar ? '1' : '0')
    localStorage.setItem(PREF.sidebarTab, configState.prefs.sidebarTab)
    localStorage.setItem(PREF.sidebarWidth, String(configState.prefs.sidebarWidth))
    localStorage.setItem(PREF.export, configState.prefs.exportFormat)
    localStorage.setItem(PREF.startup, configState.prefs.startup)
    localStorage.setItem(PREF.recordRecent, configState.prefs.recordRecent ? '1' : '0')
    localStorage.setItem(PREF.statusbar, configState.prefs.showStatusbar ? '1' : '0')
    localStorage.setItem(PREF.fold, configState.prefs.foldMarks === false ? '0' : '1')
    localStorage.setItem(PREF.revealInlineMarks, configState.prefs.revealInlineMarks ? '1' : '0')
    localStorage.setItem(PREF.brushCursor, configState.prefs.brushCursor === false ? '0' : '1')
  } catch {
    /* 隐私模式等场景忽略 */
  }
}

export const configState = {
  // --- 应用设置（M6.5）---------------------------------------------------
  settings: {
    font_size: 0,
    image_folder: '',
    autosave_secs: 0,
    history_limit: 100,
    history_days: 0,
    s3: { endpoint: '', bucket: '', region: '', public_base: '' },
    sync: {
      enabled: false,
      auto: false,
      endpoint: '',
      bucket: '',
      region: '',
      prefix: '',
      root: '',
      access_key: '',
      secret_key: '',
      has_secret: false,
      secret_in_file: false,
      delete_ack: false,
    },
    recent: [],
    notes_root: '',
  } as Settings,
  /** 笔记库路径的规范形式（/tmp 在 macOS 实际是 /private/tmp）；用于判断稿件是否在库里。 */
  notesRootCanon: '',
  prefs: loadPrefs() as SettingsPrefs,
}
const systemDark = matchMedia('(prefers-color-scheme: dark)')
export function applyPaper() {
  document.documentElement.dataset.paper = resolvePaper(configState.prefs.paper, systemDark.matches)
}
applyPaper()
systemDark.addEventListener('change', applyPaper)

export function initLibraryLayout() {
  // 已经配置过笔记库但尚未保存过窗口偏好的用户仍可直接看到书架。
  if (!configState.settings.notes_root) return
  try {
    if (localStorage.getItem(PREF.sidebar) === null && localStorage.getItem(PREF.mode) === null) {
      configState.prefs.showSidebar = true
      configState.prefs.mode = 'detailed'
    }
  } catch { /* 存储受限时保留内存中的状态 */ }
}

document.documentElement.dataset.sidebar = configState.prefs.showSidebar ? '1' : '0'
document.documentElement.dataset.sidebarTab = configState.prefs.sidebarTab
document.documentElement.dataset.statusbar = configState.prefs.showStatusbar ? '1' : '0'
document.documentElement.style.setProperty('--md-col-w', `${configState.prefs.colWidth}px`)
document.documentElement.style.setProperty('--sidebar-w', `${configState.prefs.sidebarWidth}px`)
