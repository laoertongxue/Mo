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
  if (!tabs.includes(t)) return false
  const pathAtSave = t.path
  const sameTarget = () => tabs.includes(t) && t.path === pathAtSave
  const initialRev = t.rev
  if (!t.path) {
    if (t.id !== docState.curId) await gotoTab(t.id)
    return sameTarget() && docState.curId === t.id && doSaveAs(t)
  }
  try {
    // 与 loadSourcePane 一样：先等编辑队列，避免 Enter 未落盘就保存。
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    if (!sameTarget() || (downloaded !== undefined && initialRev !== revAtSave)) return false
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
    if (sameTarget()) documentAlert(t, 'save', `保存失败：${String(e)}`, async () => {
      if (!sameTarget()) return false
      if (downloaded !== undefined && t.rev !== initialRev) {
        renderStats('文稿已变化，请重新同步')
        return false
      }
      return saveTab(t, triggerSync, downloaded)
    }, async () => sameTarget() && doSaveAs(t))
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
  const oldPath = t.path
  const sameTarget = () => tabs.includes(t) && t.path === oldPath
  const retry = async () => sameTarget() && doSaveAs(t)
  try {
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    if (!sameTarget()) return false
    const oldDraftKey = draftKeyFor(t)
    const out = await invoke<SaveOut | null>('save_document_as', { tab: t.id })
    if (!sameTarget()) return false
    if (!out) {
      renderStats('已取消另存为，原文稿保持不变')
      return false
    }
    const p = out.path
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
      for (const key of draftKeysToRetire(oldDraftKey, p)) void retireDraft(t, key, undefined, key !== oldDraftKey)
      armSaveCadence()
      if (out.scrubbed) await resyncAfterScrub(t)
    }
    renderTabBar()
    await refreshLibrary()
    updateCrumb()
    if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
    const saved = clean && tabs.includes(t) && t.path === p && canClose(t, editTail.has(t.id))
    renderStats(saved ? `已另存为 · ${p}` : `已另存为旧版本 · ${p}（期间有新编辑，尚未保存）`)
    rememberRecent(p)
    return saved
  } catch (e) {
    if (sameTarget()) documentAlert(t, 'save', `另存为失败：${String(e)}`, retry, retry)
    return false
  }
}

/** 保存刮掉 ZWSP 后：任意标签都刷新块表；当前标签再对齐光标。 */
async function resyncAfterScrub(t: Tab): Promise<void> {
  const { path, rev } = t
  const valid = () => tabs.includes(t) && t.path === path && t.rev === rev && !editTail.has(t.id)
  t.fullRaw = ''
  const meta = await invoke<DocMeta>('doc_meta', { tab: t.id })
  if (!valid()) return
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
    if (!valid() || t.id === docState.curId) return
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
  if (!valid() || t.id !== docState.curId) return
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
  if (src === null || !valid() || t.id !== docState.curId) return
  await activateBlock(idx, src, Math.min(editorState.caretRaw, src.length))
}

let savingAll = false

/** 保存所有脏标签（没有路径的会切过去走另存为）。 */
export async function saveAll(): Promise<void> {
  if (savingAll) return renderStats('正在保存全部文稿')
  savingAll = true
  const original = cur()
  let switchedTo: Tab | undefined
  const saved = new Set<Tab>()
  const pending = (t: Tab) => t.dirty || editTail.has(t.id)
  try {
    for (const t of [...tabs]) {
      await editTail.get(t.id)
      if (!tabs.includes(t) || !t.dirty || editTail.has(t.id)) continue
      if (!t.path && cur() !== t) switchedTo = t
      if (await saveTab(t)) saved.add(t)
    }
    if (original && tabs.includes(original) && switchedTo && cur() === switchedTo)
      await gotoTab(original.id)
    const remaining = tabs.filter(pending)
    const count = [...saved].filter(t => !pending(t)).length
    if (remaining.length) {
      const names = remaining.map(t => t.path || '未命名 · ' + t.id)
      renderStats(`已保存 ${count} 个文档，仍有 ${names.length} 个未保存：${names.join('、')}`)
    } else renderStats(count ? `已保存 ${count} 个文档` : '没有需要保存的文档')
  } catch (e) {
    renderStats(`全部保存中断，请检查未保存文稿：${String(e)}`)
  } finally {
    savingAll = false
  }
}
