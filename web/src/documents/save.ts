import type { Tab, SaveOut, DocMeta } from '../app/types'
import { docState, cur, tabs } from './session'
import { gotoTab, renderTabBar } from './tabs'
import { editTail, editorState } from '../editor/session'
import { invoke } from '@tauri-apps/api/core'
import { documentAlert, renderStats, statusState, updateCrumb } from '../app/status'
import { markSaved, canClose } from '../save-state'
import { draftKeyFor, draftKeysToRetire } from '../draft-key'
import { retireDraft } from './lifecycle'
import { armSaveCadence } from './drafts'
import { refreshLibrary } from '../library/notes'
import { configState } from '../settings/preferences'
import { syncCurrent } from '../sync/documents'
import { readingViews, rememberReading } from '../settings/reading'
import { refreshBacklinks } from '../library/backlinks'
import { rememberRecent } from './recent'
import { normalizeSource } from '../proxy'
import { overlayState } from '../editor/overlay'
import { applyFocusMark } from '../editor/modes'
import { drawCaret } from '../editor/caret'
import { activateBlock } from '../editor/activation'

/** 存某个标签页的文档。没有路径就走另存为。 */
export async function saveTab(t: Tab, triggerSync = true, downloaded?: string): Promise<boolean> {
  if (!t.path) {
    if (t.id !== docState.curId) await gotoTab(t.id)
    return docState.curId === t.id && doSaveAs()
  }
  try {
    // 与 loadSourcePane 一样：先等编辑队列，避免 Enter 未落盘就保存。
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    const pathAtSave = t.path
    const out = await invoke<SaveOut>('save_document', { tab: t.id, downloaded })
    if (!tabs.includes(t) || t.path !== pathAtSave) return false
    // 保存期间又输入过（rev 变了）：磁盘上只是旧版本，不能清脏标记/草稿。
    if (t.rev !== revAtSave || editTail.has(t.id)) {
      renderTabBar()
      renderStats('保存期间有新编辑，请再次保存')
      return false
    }
    markSaved(t, Date.now())
    if (t.id === docState.curId) {
      docState.dirty = false
      statusState.lastSavedAt = t.savedAt
      updateTitle()
    }
    void retireDraft(t)
    armSaveCadence()
    if (out.scrubbed) await resyncAfterScrub(t)
    renderTabBar()
    void refreshLibrary()
    if (!canClose(t, editTail.has(t.id))) return false
    if (
      triggerSync &&
      t.id === docState.curId &&
      !docState.autoSyncing &&
      configState.settings.sync.enabled &&
      configState.settings.sync.auto
    ) {
      docState.autoSyncing = true
      queueMicrotask(() => {
        void syncCurrent(t).finally(() => {
          docState.autoSyncing = false
        })
      })
    }
    return true
  } catch (e) {
    if (tabs.includes(t)) documentAlert(t, 'save', `保存失败：${String(e)}`, () => saveTab(t), () => doSaveAs(t))
    return false
  }
}

// --- 打开 / 保存（M0.6）-------------------------------------------------

/** 标题：文件名 + 脏标记（●）+ 块数。 */
export function updateTitle() {
  const name = docState.docPath ? docState.docPath.split(/[\\/]/).pop()! : '未命名'
  document.title = `${docState.dirty ? '● ' : ''}${name} · ${docState.titleBase}`
}

/** Ctrl+S：**原样写回**磁盘（Model B）。 */
export async function doSave() {
  const t = cur()
  if (!t) return
  if (!t.path) return doSaveAs()
  await saveTab(t)
}

/** Ctrl+Shift+S：另存为。对话框在 Rust 里，未命名文档也走这里。 */
export async function doSaveAs(t = cur()): Promise<boolean> {
  if (!t || !tabs.includes(t)) return false
  try {
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    const oldDraftKey = draftKeyFor(t)
    const out = await invoke<SaveOut | null>('save_document_as', { tab: t.id })
    if (!out || !tabs.includes(t)) return false
    const p = out.path
    const oldPath = t.path
    t.path = p
    t.draftKeyOverride = undefined
    if (oldPath && oldPath !== p) delete readingViews[oldPath]
    rememberReading(p, t.reading)
    const clean = t.rev === revAtSave && !editTail.has(t.id)
    if (clean) markSaved(t, Date.now())
    if (t.id === docState.curId) {
      docState.docPath = p
      if (configState.prefs.recordRecent) sessionStorage.setItem('md-path', p)
      if (clean) {
        docState.dirty = false
        statusState.lastSavedAt = t.savedAt
      }
      updateTitle()
    }
    if (clean) {
      // 在刷新前排入 delete_draft，避免删除刷新期间新写的草稿。
      for (const key of draftKeysToRetire(oldDraftKey, p)) void retireDraft(t, key)
      armSaveCadence()
      if (out.scrubbed) await resyncAfterScrub(t)
    }
    renderTabBar()
    await refreshLibrary()
    updateCrumb()
    if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
    renderStats(clean ? `已另存为 · ${p}` : `已另存为旧版本 · ${p}（期间有新编辑，尚未保存）`)
    rememberRecent(p)
    return clean && canClose(t, editTail.has(t.id))
  } catch (e) {
    if (tabs.includes(t)) documentAlert(t, 'save', `另存为失败：${String(e)}`, () => doSaveAs(t), () => doSaveAs(t))
    return false
  }
}

/** 保存刮掉 ZWSP 后：任意标签都刷新块表；当前标签再对齐光标。 */
async function resyncAfterScrub(t: Tab): Promise<void> {
  t.fullRaw = ''
  const meta = await invoke<DocMeta>('doc_meta', { tab: t.id })
  t.blocks = meta.blocks
  t.byteLen = meta.byte_len
  if (t.id !== docState.curId) {
    if (meta.block_count === 0) {
      t.activeBlock = -1
      t.activeRaw = ''
      t.activeNorm = ''
      t.caretRaw = 0
      return
    }
    let idx = t.activeBlock
    if (idx < 0 || idx >= meta.block_count) idx = meta.block_count - 1
    const src = await invoke<string | null>('get_block_source', { tab: t.id, index: idx })
    if (src === null) {
      t.activeBlock = -1
      t.activeRaw = ''
      t.activeNorm = ''
      t.caretRaw = 0
      return
    }
    t.activeBlock = idx
    t.activeRaw = src
    t.activeNorm = normalizeSource(src)
    t.caretRaw = Math.min(t.caretRaw, src.length)
    return
  }
  editorState.v.setBlocks(meta.blocks)
  await editorState.v.whenSettled()
  if (meta.block_count === 0) {
    editorState.activeBlock = -1
    editorState.activeRaw = ''
    editorState.activeNorm = ''
    editorState.caretRaw = 0
    overlayState.paintBaseRaw = ''
    t.activeBlock = -1
    t.activeRaw = ''
    t.activeNorm = ''
    t.caretRaw = 0
    applyFocusMark()
    drawCaret()
    return
  }
  let idx = editorState.activeBlock
  if (idx < 0 || idx >= meta.block_count) idx = meta.block_count - 1
  const src = await invoke<string | null>('get_block_source', { tab: t.id, index: idx })
  if (src === null) return
  await activateBlock(idx, src, Math.min(editorState.caretRaw, src.length))
}

/** 保存所有脏标签（没有路径的会切过去走另存为）。 */
export async function saveAll(): Promise<void> {
  const dirty = tabs.filter((t) => t.dirty)
  if (!dirty.length) {
    renderStats('没有需要保存的文档')
    return
  }
  let ok = 0
  for (const t of dirty) if (await saveTab(t)) ok++
  renderStats(`已保存 ${ok}/${dirty.length} 个文档`)
}
