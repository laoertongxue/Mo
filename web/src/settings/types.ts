/** 应用设置的形状（与 Rust 侧 `app/settings.rs` 的 `Settings` 对应）。 */
export type Settings = {
  font_size: number
  image_folder: string
  autosave_secs: number
  history_limit: number
  history_days: number
  s3: {
    endpoint: string
    bucket: string
    region: string
    public_base: string
  }
  sync: {
    enabled: boolean
    auto: boolean
    endpoint: string
    bucket: string
    region: string
    prefix: string
    root: string
    access_key: string
    secret_key: string
    has_secret: boolean
    secret_in_file: boolean
    delete_ack: boolean
  }
  recent: string[]
  recent_hidden?: boolean
  /** 笔记库目录。空 = 还没选。 */
  notes_root: string
}

/** @deprecated 旧极简/详细模式；外壳已改为独立侧栏开关，仅作兼容读取。 */
export type WindowMode = 'minimal' | 'detailed'

export type SidebarTab = 'files' | 'search' | 'backlinks'

/** 前端本地偏好（不进 Rust Settings；存在 localStorage，换机器不迁移）。 */
export type SettingsPrefs = {
  favoriteFonts?: string[]
  defaultFont: string
  paper: import('./paper').Paper
  mode: WindowMode
  colWidth: number
  spellcheck: boolean
  autoUpload: boolean
  networkImages?: 'ask' | 'never' | 'always'
  showOutline: boolean
  showSidebar: boolean
  sidebarTab: SidebarTab
  sidebarWidth: number
  /** 快速导出（更多菜单）用的默认格式。 */
  exportFormat: 'html' | 'pdf' | 'png'
  /** 启动：恢复上次文件 / 空白文档。 */
  startup: 'last' | 'blank'
  /** 是否写入最近打开列表。 */
  recordRecent: boolean
  /** 底部状态栏。 */
  showStatusbar: boolean
  /** 高级选项，默认不在正文展开 Markdown。 */
  revealInlineMarks?: boolean
  /** 仅在开启行内标记后使用。 */
  foldMarks: boolean
  brushCursor: boolean
}

/** 阅读排版是**当前文档**的视图状态，不进全局设置。 */
export type ReadingView = {
  fontSize: number
  colWidth: number
  fontFamily: string // 空字符串跟随全局，否则固定使用这一篇的字体。
  lineHeight: number
  paraGap: number
}

/** 设置面板的回调。 */
export type SettingsPanelHandlers = {
  onSave: (s: Settings, docTags: { path: string; tags: string[] } | null) => Promise<void>
  getPrefs: () => SettingsPrefs
  onPrefsChange: (p: SettingsPrefs) => void
  /** 取消 / Esc / 关闭：丢掉这次修改，回到打开前。 */
  onAbandon: (s: Settings, prefs: SettingsPrefs, reading: ReadingView) => void
  /** 编辑器页上的写作视图。 */
  onEditorAction: (id: 'focus' | 'typewriter' | 'zen') => void
  getEditorModes: () => { focus: boolean; typewriter: boolean; zen: boolean }
  /** 测试 S3 预签名服务（不真正上传文件）。 */
  onTestS3: (cfg: Settings['s3']) => Promise<string>
  /** 测试 S3 文件同步配置。 */
  onTestSync: (cfg: Settings['sync']) => Promise<string>
  onPickSyncRoot: () => Promise<string | null>
  onPickNotesRoot: () => Promise<string | null>
  onOpenTrash: () => void
  /** 当前已打开且有路径的笔记标签；无路径时返回 null。 */
  onGetDocTags: () => { path: string; title: string; tags: string[] } | null
  onGetReading: () => ReadingView
  hasDocument?: () => boolean
  onSetReading: (r: ReadingView) => void
}

/** 阅读设置独立浮层：只作用于当前文档，不进入应用设置。 */
export type ReadingPopoverHandlers = {
  getFavoriteFonts?: () => string[] | undefined
  getDefaultFont?: () => string
  getReading: () => ReadingView
  getDefaults: () => ReadingView
  getLabel: () => string
  onChange: (r: ReadingView) => void
  onReset: () => void
  isDocked: () => boolean
  onToggleDock: () => boolean
  onClose: () => void
}
