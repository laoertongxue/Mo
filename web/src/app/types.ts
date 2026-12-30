import type { BlockMeta, U16Adjust } from '../virtual'
import type { NoteCard } from '../library'
import type { ReadingView } from '../ui'
import type { DocumentPosition } from '../documents/position'

export type DocMeta = {
  path: string
  byte_len: number
  block_count: number
  blocks: BlockMeta[]
}

export type NoteScan = {
  notes: NoteCard[]
  truncated: boolean
  total_markdown: number
  skipped_dirs: string[]
}

/** Rust 侧 `app::files::SaveOut`：落盘路径 + 是否刮掉了 Enter 占位 ZWSP。 */
export type SaveOut = {
  path: string
  scrubbed: boolean
}

/** Rust 侧 `doc::edit::EditOut` 的前端镜像。 */
export type EditOut = {
  source_version: number
  source_lines: number
  block_count: number
  caret_block: number
  caret_u16: number
  caret_block_u16: number
  caret_source: string
  restored_selection?: import('../editor-context').SpanSel & { start: number; end: number }
  u16_delta: number
  line_delta?: number
  win_from: number
  win_old_len: number
  win_new_len: number
  meta: BlockMeta[]
  html: string[]
  /** 整篇重建：块表整体替换（此时 html 为空，前端按视口重取）。 */
  full: boolean
  /** 文档级定义（脚注/引用定义）这次变了 → 要把已挂载的块重渲染。 */
  defs_changed: boolean
}

/** Rust 侧 `app::s3_sync::SyncResult`。 */
export type SyncResult = {
  action: string
  message: string
  remote_key: string
  conflict_path: string | null
  remote_text: string | null
}

export type SyncRootResult = {
  uploaded: number
  downloaded: number
  deleted_remote: number
  trashed_local: number
  conflicts: number
  in_sync: number
  skipped: number
  errors: string[]
  conflict_paths: string[]
  pending_deletes: number
  pending_delete_names: string[]
  pending_plan: string
  sync_target: string
  planned_uploads: number
  planned_downloads: number
  planned_conflicts: number
  planned_upload_names: string[]
  planned_download_names: string[]
  planned_conflict_names: string[]
  planned_skip_names: string[]
}

/** Rust 侧 `app::search::SearchHit`。 */
export type SearchHit = {
  block: number
  u16_start: number
  u16_end: number
  line: number
  preview: string
}

/** Rust 侧 `app::outline::OutlineItem`。 */
export type OutlineItem = {
  block: number
  level: number
  text: string
  u16_start: number
}

/** Rust 侧 `app::media::SavedImage`。 */
export type SavedImage = {
  abs_path: string
  rel_path: string
}

/** Rust ParagraphEnd：还没写进 Markdown 的文末落点。 */
export type ParagraphEnd = {
  offset: number
  prefix: string
  eol: string
  line: number
  gap?: { index: number; row: number }
}

/** 一个标签页（文档）。 */
export type Tab = {
  id: string
  path: string
  dirty: boolean
  blocks: BlockMeta[]
  paragraphEnd?: ParagraphEnd
  /** 未选文件位置时的名称仅写入草稿元数据，不改正文或草稿键。 */
  draftTitle?: string
  saving?: boolean
  savingDone?: Promise<void>
  closing?: boolean
  /** 仅记录一笔可核验的源码替换。不得持有全文切片。 */
  sourceChange?: {
    action: 'undo' | 'redo'
    rev: number
    at: number
    remove: string
    insert: string
  }
  fileSave?: { requested: boolean; saved: boolean }
  protectedRevision?: number
  trashedRevision?: number
  activeBlock: number
  activeRaw: string
  activeNorm: string
  caretRaw: number
  titleBase: string
  /** 成功落地的编辑次数。查找结果绑在这个版本上。 */
  rev: number
  /** 源码模式，或整篇选中时，已确认的全文。 */
  fullRaw: string
  /** 代理框里现在是整篇，不是当前块。跟着标签走，不能留在全局上。 */
  whole: boolean
  /** 长稿正文全选仅保留末端坐标，正文及撤销栈由 Rust 持有。 */
  wholeExtent?: number
  /** 后台标签上还没写进块对象的 UTF-16 平移。当前标签的平移在虚拟滚动器里。 */
  u16: U16Adjust
  /** 上次成功落盘的时间（ms）；未命名的新文档为 0。 */
  savedAt: number
  /** 打开时的字节数（状态栏 KB 用；编辑后不实时重算）。 */
  byteLen: number
  /** 当前文档的阅读排版；按文件路径持久化，切换标签各自保留。 */
  reading: ReadingView
  /** 恢复了历史版本或草稿，还没写入文件。 */
  restoredPending?: boolean
  unresolvedDraft?: string
  /** 从旧未命名草稿恢复：沿用原草稿键，避免新 tab id 覆盖另一份草稿。 */
  draftKeyOverride?: string
  /** 切走或重新打开时的阅读锚点和插入点。 */
  position?: DocumentPosition
  /** front matter 展开态按标签保留，避免一篇展开后所有文档跟着展开。 */
  fmOpen?: boolean
}
