import type { Tab, SaveOut, DocMeta, ParagraphEnd } from '../app/types'
import { docState, cur, tabs } from './session'
import { documentName } from '../document-title'
import { gotoTab, renderTabBar } from './tabs'
import { editTail, editorState, selection, srcModeOn } from '../editor/session'
import { syncSourceView } from '../editor/source'
import { gapPoint } from '../editor/block-source'
import { proxy } from '../editor/instance'
import { invoke } from '@tauri-apps/api/core'
import { clearDocumentAlert, documentAlert, renderStats, statusState, updateCrumb, updateDirtyUI } from '../app/status'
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
import { rememberPosition } from './position'
import { normalizeSource } from '../proxy'
import { overlayState } from '../editor/overlay'
import { applyFocusMark } from '../editor/modes'
import { drawCaret } from '../editor/caret'
import { activateBlock } from '../editor/activation'

/** 存某个标签页的文档。没有路径就走另存为。 */
export async function saveTab(t: Tab, triggerSync = true, downloaded?: string): Promise<boolean> {
  if (!tabs.includes(t) || t.saving) return false
  const pathAtSave = t.path
  const sameTarget = () => tabs.includes(t) && t.path === pathAtSave
  const initialRev = t.rev
  if (!t.path) {
    if (t.id !== docState.curId) await gotoTab(t.id)
    return sameTarget() && docState.curId === t.id && doSaveAs(t)
  }
  t.saving = true
  try {
    if (typeof document !== 'undefined' && cur() === t) updateDirtyUI()
    // 与 loadSourcePane 一样：先等编辑队列，避免 Enter 未落盘就保存。
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    if (!sameTarget() || (downloaded !== undefined && initialRev !== revAtSave)) return false
    const out = await invoke<SaveOut>('save_document', { tab: t.id, downloaded })
    if (!tabs.includes(t) || t.path !== pathAtSave) return false
    // 保存期间又输入过（rev 变了）：磁盘上只是旧版本，不能清脏标记/草稿。
    if (t.rev !== revAtSave || editTail.has(t.id)) {
      clearDocumentAlert(t, 'save')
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
    rememberPosition(t)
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
  } finally {
    t.saving = false
    if (typeof document !== 'undefined' && cur() === t) updateDirtyUI()
  }
}

// --- 打开 / 保存（M0.6）-------------------------------------------------

/** 标题：文件名 + 脏标记（●）+ 块数。 */
export function updateTitle() {
  const name = documentName(cur())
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
export async function doSaveAs(t: Tab | null = cur()): Promise<boolean> {
  if (!t || !tabs.includes(t) || t.saving) return false
  const oldPath = t.path
  const sameTarget = () => tabs.includes(t) && t.path === oldPath
  const retry = async () => sameTarget() && doSaveAs(t)
  t.saving = true
  try {
    if (typeof document !== 'undefined' && cur() === t) updateDirtyUI()
    await editTail.get(t.id)
    if (editTail.has(t.id)) return false
    const revAtSave = t.rev
    if (!sameTarget()) return false
    const oldDraftKey = draftKeyFor(t)
    const out = await invoke<SaveOut | null>('save_document_as', { tab: t.id, suggestedName: t.draftTitle })
    if (!sameTarget()) return false
    if (!out) {
      renderStats('已取消另存为，原文稿保持不变')
      return false
    }
    const p = out.path
    t.path = p
    t.draftTitle = undefined
    t.draftKeyOverride = undefined
    if (oldPath && oldPath !== p) delete readingViews[oldPath]
    rememberReading(p, t.reading)
    const clean = t.rev === revAtSave && !editTail.has(t.id)
    if (clean) markSaved(t, Date.now())
    else clearDocumentAlert(t, 'save')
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
    if (saved) rememberPosition(t)
    return saved
  } catch (e) {
    if (sameTarget()) documentAlert(t, 'save', `另存为失败：${String(e)}`, retry, retry)
    return false
  } finally {
    t.saving = false
    if (typeof document !== 'undefined' && cur() === t) updateDirtyUI()
  }
}

/** 保存刮掉 ZWSP 后：任意标签都刷新块表；当前标签再对齐光标。 */
async function resyncAfterScrub(t: Tab): Promise<void> {
  const { path, rev } = t
  const valid = () => tabs.includes(t) && t.path === path && t.rev === rev && !editTail.has(t.id)
  // 自动保存会移除 Enter / 插图产生的空段。保持落点，避免下一键写回表格或图表。
  const active = t.id === docState.curId ? editorState : t
  const restoreEnd = !t.whole && (
    (t.paragraphEnd && active.activeBlock === t.blocks.length) ||
    (active.activeRaw === '\u200b' && active.activeBlock === t.blocks.length - 1)
  )
  const previousBlocks = t.blocks
  const gapLine = !t.whole && t.paragraphEnd?.gap && active.activeBlock === t.blocks.length
    ? t.paragraphEnd.line
    : !t.whole && active.activeRaw === '\u200b' && active.activeBlock < t.blocks.length - 1
      ? t.blocks[active.activeBlock]?.start_line : undefined
  const seq = restoreEnd || gapLine !== undefined ? selection.dragSeq : 0
  t.paragraphEnd = undefined
  t.fullRaw = ''
  const meta = await invoke<DocMeta>('doc_meta', { tab: t.id })
  if (!valid()) return
  t.blocks = meta.blocks
  t.u16 = { from: 0, bias: 0 }
  t.byteLen = meta.byte_len
  if ((restoreEnd || gapLine !== undefined) && meta.block_count > 0) {
    // 空段在表格、图或正文之前时，旧块下标已指向它的下一个块。
    const next = gapLine === undefined ? -1 : meta.blocks.findIndex(b => b.start_line > gapLine)
    const point = gapLine === undefined
      ? await invoke<ParagraphEnd | null>('paragraph_end', { tab: t.id })
      : next < 0 ? undefined : gapPoint(meta.blocks[next], next, gapLine)
    if (!valid()) return
    if (point && (t.id !== docState.curId || seq === selection.dragSeq)) {
      t.paragraphEnd = point
      t.activeBlock = meta.block_count
      t.activeRaw = t.activeNorm = ''
      t.caretRaw = 0
      if (t.id !== docState.curId) return
      if (srcModeOn) await syncSourceView(t.id)
      if (!valid() || t.id !== docState.curId) return
      if (gapLine === undefined && previousBlocks.length === meta.block_count + 1 &&
          editorState.activeRaw === '\u200b' && editorState.activeBlock === meta.block_count &&
          editorState.v.metaCount() === previousBlocks.length) {
        // 只有尾部占位段消失时，保留其他节点及已量好的高度。否则自动保存会
        // 重新渲染整屏，导致放大中的图表缩回、滚动位置丢失。
        editorState.v.spliceBlocks(meta.block_count, 1, [])
        editorState.v.commitU16()
        t.blocks = previousBlocks
      } else {
        editorState.v.setBlocks(meta.blocks)
      }
      await editorState.v.whenSettled()
      if (valid() && t.id === docState.curId && seq === selection.dragSeq)
        await activateBlock(meta.block_count, '', 0, document.activeElement === proxy.ta)
      return
    }
  }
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
      const names = remaining.map((t: Tab) => t.path || t.draftTitle || '未命名 · ' + t.id)
      renderStats(`已保存 ${count} 个文档，仍有 ${names.length} 个未保存：${names.join('、')}`)
    } else renderStats(count ? `已保存 ${count} 个文档` : '没有需要保存的文档')
  } catch (e) {
    renderStats(`全部保存中断，请检查未保存文稿：${String(e)}`)
  } finally {
    savingAll = false
  }
}
