import { lazyPanel } from '../ui/lazy-panel'
import { fillWelcomeRecent } from '../app/actions'
import {
  gotoTab,
  closeTab,
  openDoc,
  renderStats,
  updateDocInfo,
  saveTab,
  refreshLibrary,
  applyEdit,
  syncSourceView,
} from './actions'
import { srcModeOn, editTail, enqueueTabEdit } from '../editor/session'
import { createHistoryPanel, createTrashPanel, type TrashEntryInfo, askInApp } from '../ui'
import { invoke } from '@tauri-apps/api/core'
import { tabs, docState, cur } from './session'
import type { Tab, EditOut } from '../app/types'

let historyTarget: { tab: Tab; rev: number } | undefined

export const historyPanel = lazyPanel(() => createHistoryPanel({
  list: (path) => invoke('history_list', { path }),
  read: (path, id) => invoke('history_read', { path, id }),
  restore: (path, id) => restoreHistoryVersion(path, id),
  remove: (path, id) => invoke('history_delete', { path, id }),
  trashed: (path) => invoke('history_trashed', { path }),
  untrash: (path, id) => invoke('history_untrash', { path, id }),
  capture: (path) => invoke('history_capture', { path }).then(() => undefined),
  current: async (path) => {
    const t = tabs.find((x) => x.path === path)
    if (!t) throw new Error('这个文件已经不在标签里了')
    if (t.id !== docState.curId) await gotoTab(t.id)
    return invoke<string>('get_document_text', { tab: t.id })
  },
}))

export const trashPanel = lazyPanel(() => createTrashPanel({
  list: () => invoke<TrashEntryInfo[]>('trash_list'),
  restore: async (id) => {
    const path = await invoke<string>('trash_restore', { id })
    if (!path) await fillWelcomeRecent()
    return path
  },
  purge: (id) => invoke('trash_purge', { id }),
  open: (path) => openDoc(path, true).then(() => undefined),
}))

export function pathLabel(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

export async function openHistory(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats('先保存这个文档，再查看版本历史')
    return
  }
  const path = t.path
  await editTail.get(t.id)
  const ready = () => cur() === t && t.path === path && !editTail.has(t.id)
  if (!ready()) return renderStats('文稿已变化，请重新打开版本历史')
  if (t.dirty && !(await saveTab(t))) return
  if (!ready() || t.dirty) return renderStats('文稿已变化，请重新打开版本历史')
  historyTarget = { tab: t, rev: t.rev }
  historyPanel.get().show(path, pathLabel(path))
}

export async function trashCurrentFile(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats('当前文档还没有保存路径')
    return
  }
  const path = t.path
  const sameTarget = () => cur() === t && t.path === path
  if (
    !(await askInApp(
      `把「${pathLabel(t.path)}」移入回收站？文件会移到墨的应用数据回收站（可在应用内恢复），不会进系统废纸篓。`,
      '移入回收站',
    ))
  )
    return
  if (!sameTarget()) return renderStats('文稿已切换或改名，已取消移入回收站')
  if (t.dirty && !(await saveTab(t))) return
  if (!sameTarget() || t.dirty) return renderStats('文稿已变化，已取消移入回收站')
  try {
    await invoke('trash_file', { path })
    await closeTab(t.id, 'trash')
    await refreshLibrary()
    renderStats('已移入回收站')
  } catch (e) {
    renderStats(`移入回收站失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}

async function restoreHistoryVersion(path: string, id: string): Promise<void> {
  const t = tabs.find((x) => x.path === path)
  if (!t) throw new Error('这个文件已经不在标签里了')
  if (cur() !== t || (historyTarget && (historyTarget.tab !== t || historyTarget.rev !== t.rev)))
    throw new Error('文稿已变化，请重新打开版本历史')
  const rev = t.rev
  const checkTarget = (active: string) => {
    if (!tabs.includes(t) || t.path !== path || t.rev !== rev || docState.curId !== active)
      throw new Error('文稿已变化，请重新选择版本')
  }
  if (editTail.has(t.id)) throw new Error('文稿正在编辑，请稍后重试')
  const text = await invoke<string>('history_read', { path, id })
  checkTarget(t.id)
  if (editTail.has(t.id)) throw new Error('文稿正在编辑，请稍后重试')
  const restoring = enqueueTabEdit(t.id, async () => {
    checkTarget(t.id)
    const before = await invoke<string>('get_document_text', { tab: t.id })
    checkTarget(t.id)
    if (editTail.get(t.id) !== ownTail) throw new Error('文稿正在编辑，已取消恢复')
    if (before === text) return renderStats('当前内容就是这个版本')
    await applyDocumentText(t, text, before, undefined, true)
    if (historyTarget?.tab === t) historyTarget.rev = t.rev
    if (cur() !== t) return
    renderStats('已恢复历史版本，尚未写盘；确认后按保存')
    updateDocInfo()
  })
  const ownTail = editTail.get(t.id)
  await restoring
}

/** 把整篇文本作为一次可撤销的编辑落进当前文档（不写盘）。 */
export async function applyDocumentText(t: Tab, text: string, snapshot?: string, valid?: () => boolean, fromHistory = false): Promise<void> {
  const before = snapshot ?? await invoke<string>('get_document_text', { tab: t.id })
  if (valid && !valid()) throw new Error('文稿已变化，已取消恢复')
  if (before === text) return
  const out = await invoke<EditOut>('edit', {
    tab: t.id,
    start: 0,
    end: before.length,
    snapshotSource: before,
    text,
  })
  applyEdit(out, false, t.id)
  if (fromHistory) t.restoredPending = true
  t.fullRaw = text
  t.whole = false
  if (t.id === docState.curId && srcModeOn) await syncSourceView(t.id)
}
