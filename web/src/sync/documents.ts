import { saveTab } from '../documents/actions'
import { cur, tabs } from '../documents/session'
import { renderStats, reportFailure } from '../app/status'
import { editTail, enqueueTabEdit } from '../editor/session'
import { invoke } from '@tauri-apps/api/core'
import type { SyncResult, SyncRootResult } from '../app/types'
import { canApplyDownload } from '../save-state'
import { applyDocumentText, pathLabel } from '../documents/history'
import { openSettings } from '../settings/controller'
import { reviewSync } from './review'
import { refreshLibrary } from '../app/actions'

export async function syncCurrent(t = cur()): Promise<void> {
  if (!t?.path) {
    renderStats('先保存这个文档，再同步')
    return
  }
  if (t.dirty && !(await saveTab(t, false))) return
  const rev = t.rev
  const path = t.path
  if (editTail.has(t.id)) {
    renderStats('正在处理输入，请稍后重新同步')
    return
  }
  renderStats('正在同步到 S3…')
  try {
    const r = await invoke<SyncResult>('sync_document', { tab: t.id })
    if (r.action === 'downloaded' && r.remote_text !== null) {
      const remote = r.remote_text
      if (!tabs.includes(t) || !canApplyDownload(t, rev, path, editTail.has(t.id))) {
        renderStats('同步期间文档已变化，已保留本地内容，请重新同步')
        return
      }
      // 入队到执行之间仍可能发生编辑。只忽略本次下载自己的队尾。
      let applied = false
      const download = enqueueTabEdit(t.id, async () => {
        let cancelled = false
        const valid = () => {
          const pending = editTail.get(t.id) !== ownTail
          cancelled = !tabs.includes(t) || !canApplyDownload(t, rev, path, pending)
          return !cancelled
        }
        if (!valid()) return
        try {
          await applyDocumentText(t, remote, undefined, valid)
          applied = true
        } catch (error) {
          if (!cancelled) throw error
        }
      })
      const ownTail = editTail.get(t.id)
      await download
      if (!applied || !tabs.includes(t) || t.path !== path || editTail.has(t.id)) {
        renderStats('同步期间文档已变化，已保留本地内容，请重新同步')
        return
      }
      if (!(await saveTab(t, false, remote))) {
        renderStats('远端版本已进入编辑器，保存或同步记录尚未确认，请检查后再同步')
        return
      }
    }
    const suffix = r.conflict_path ? ` · ${pathLabel(r.conflict_path)}` : ''
    renderStats(`${r.message}${suffix}`)
  } catch (e) {
    reportFailure(`同步失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '打开设置',
      run: () => void openSettings(),
    })
  }
}

let reviewingRoot = false

export async function syncRoot(): Promise<void> {
  if (reviewingRoot) return
  reviewingRoot = true
  try {
    let confirmedPlan: string | null = null
    let allowDelete = false
    for (;;) {
      renderStats(confirmedPlan ? '正在核对并执行同步…' : '正在扫描同步文件夹…')
      const result: SyncRootResult = await invoke('sync_root', {
        openPaths: tabs.filter(t=>t.path).map(t=>t.path),
        allowDelete,
        confirmedPlan,
      })
      if (!result.pending_plan) {
        await refreshLibrary()
        await reviewSync(result,false)
        return
      }
      if (!(await reviewSync(result,confirmedPlan !== null))) {
        renderStats('已停止，本次扫描未改动文件')
        return
      }
      confirmedPlan = result.pending_plan
      allowDelete = result.pending_deletes > 0
    }
  } catch (e) {
    reportFailure(`目录同步失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '打开设置',
      run: () => void openSettings('files'),
    })
  } finally {
    reviewingRoot = false
  }
}
