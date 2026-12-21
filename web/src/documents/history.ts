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
import { srcModeOn } from '../editor/session'
import { createHistoryPanel, createTrashPanel, type TrashEntryInfo, askInApp } from '../ui'
import { invoke } from '@tauri-apps/api/core'
import { tabs, docState, cur } from './session'
import type { Tab, EditOut } from '../app/types'

export const historyPanel = createHistoryPanel({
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
})

export const trashPanel = createTrashPanel({
  list: () => invoke<TrashEntryInfo[]>('trash_list'),
  restore: (id) => invoke<string>('trash_restore', { id }),
  purge: (id) => invoke('trash_purge', { id }),
  open: (path) => openDoc(path, true).then(() => undefined),
})

export function pathLabel(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

export async function openHistory(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats('先保存这个文档，再查看版本历史')
    return
  }
  if (t.dirty && !(await saveTab(t))) return
  historyPanel.show(t.path, pathLabel(t.path))
}

export async function trashCurrentFile(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats('当前文档还没有保存路径')
    return
  }
  if (
    !(await askInApp(
      `把「${pathLabel(t.path)}」移入回收站？文件会移到墨的应用数据回收站（可在应用内恢复），不会进系统废纸篓。`,
      '移入回收站',
    ))
  )
    return
  if (t.dirty && !(await saveTab(t))) return
  try {
    await invoke('trash_file', { path: t.path })
    await closeTab(t.id)
    await refreshLibrary()
    renderStats('已移入回收站')
  } catch (e) {
    renderStats(`移入回收站失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}

async function restoreHistoryVersion(path: string, id: string): Promise<void> {
  const t = tabs.find((x) => x.path === path)
  if (!t) throw new Error('这个文件已经不在标签里了')
  const text = await invoke<string>('history_read', { path, id })
  const before = await invoke<string>('get_document_text', { tab: t.id })
  if (before === text) {
    renderStats('当前内容就是这个版本')
    return
  }
  if (t.id !== docState.curId) await gotoTab(t.id)
  await applyDocumentText(t, text)
  renderStats('已恢复历史版本，尚未写盘；确认后按保存')
  updateDocInfo()
}

/** 把整篇文本作为一次可撤销的编辑落进当前文档（不写盘）。 */
export async function applyDocumentText(t: Tab, text: string, snapshot?: string): Promise<void> {
  const before = snapshot ?? await invoke<string>('get_document_text', { tab: t.id })
  if (before === text) return
  const out = await invoke<EditOut>('edit', {
    tab: t.id,
    start: 0,
    end: before.length,
    text,
  })
  applyEdit(out, false, t.id)
  t.fullRaw = text
  t.whole = false
  if (t.id === docState.curId && srcModeOn) await syncSourceView(t.id)
}
