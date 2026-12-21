import { openRecentDocument } from './actions'
import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import type { Tab } from '../app/types'
import { pickReusableUntitledTab } from '../draft-key'
import { tabs, docState, cur } from './session'
import { gotoTab } from './tabs'
import { newDoc } from './open'
import { applyDocumentText } from './history'
import { queueDraft } from './lifecycle'
import { reportFailure, draftProtectedAt } from '../app/status'
import { editTail, enqueueTabEdit } from '../editor/session'
import { scheduleIdle } from './drafts'
import { updateWelcome } from '../app/welcome'

/** 记住最近打开的文件。 */
export function rememberRecent(path: string) {
  if (!path || !configState.prefs.recordRecent) return
  configState.settings.recent = [path, ...configState.settings.recent.filter((p) => p !== path)].slice(0, 20)
  void invoke('save_settings', { settings: configState.settings }).then(() =>
    invoke('refresh_app_menu').catch(() => undefined),
  )
}

let welcomeFill = 0
export async function fillWelcomeRecent(): Promise<void> {
  const host = document.getElementById('welcome-recent')
  if (!host) return
  const gen = ++welcomeFill
  host.replaceChildren()
  const paths = (configState.prefs.recordRecent ? configState.settings.recent : []).slice(0, 5).map((path, index) => ({ path, index }))
  let drafts: { key: string; title: string; path: string; error?: string }[] = []
  try {
    drafts = await invoke('list_untitled_drafts')
  } catch (e) {
    if (gen === welcomeFill) reportFailure(`读取草稿列表失败：${String(e)}`, { label: '重试', run: fillWelcomeRecent })
  }
  const untitled = drafts.filter((d) => !d.path)
  if (gen !== welcomeFill) return
  host.replaceChildren()
  if (!paths.length && !untitled.length) return
  const kicker = document.createElement('div')
  kicker.className = 'kicker'
  kicker.textContent = '最近'
  host.appendChild(kicker)
  for (const { path, index } of paths) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = path.split(/[\\/]/).pop() || path
    b.title = path
    b.onclick = () => openRecentDocument(index)
    host.appendChild(b)
  }
  for (const d of untitled) {
    const row = document.createElement('div')
    row.className = 'welcome-recent-row'
    const b = document.createElement('button')
    b.type = 'button'
    if (d.error) {
      b.textContent = '草稿暂时不可读 · 重试'
      b.title = d.error
      b.setAttribute('aria-label', d.error + '，重试')
      b.onclick = () => void fillWelcomeRecent()
      host.appendChild(b)
      continue
    }
    b.textContent = `${d.title || '未命名'} · 未保存`
    b.title = '恢复这份未保存草稿'
    b.onclick = () => void openUntitledDraft(d.key)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'welcome-recent-del'
    del.textContent = '×'
    del.title = '丢弃这份草稿'
    del.setAttribute('aria-label', `丢弃草稿：${d.title || '未命名'}`)
    del.onclick = () => {
      void queueDraft(d.key, async () => {
        if (!tabs.some(t => t.draftKeyOverride === d.key)) await invoke('delete_draft', { key: d.key })
      })
        .then(() => fillWelcomeRecent())
        .catch(e => reportFailure(`丢弃草稿失败：${String(e)}`))
    }
    row.append(b, del)
    host.appendChild(row)
  }
}

async function openUntitledDraft(key: string): Promise<void> {
  try {
    await queueDraft(key, async () => {
      const existing = tabs.find(t => t.draftKeyOverride === key)
      if (existing) return gotoTab(existing.id)
      const draft = await invoke<{ text: string; mtime_ms: number } | null>('read_draft', { key })
      if (!draft) return reportFailure('这份草稿已不存在')
      let t: Tab | null = pickReusableUntitledTab(tabs) ?? null
      if (t) {
        if (t.id !== docState.curId) await gotoTab(t.id)
      } else {
        await newDoc()
        t = cur()
      }
      if (!t || !tabs.includes(t) || t.dirty || t.path || t.blocks.length || t.draftKeyOverride || editTail.has(t.id))
        throw new Error('目标标签已变化，请重试')
      t.draftKeyOverride = key
      try {
        await enqueueTabEdit(t.id, () => applyDocumentText(t, draft.text))
      } catch (e) {
        if (!t.dirty) t.draftKeyOverride = undefined
        throw e
      }
      t.restoredPending = true
      if (draft.mtime_ms) draftProtectedAt.set(t, draft.mtime_ms)
      scheduleIdle()
      updateWelcome(true)
    })
  } catch (e) {
    reportFailure(`恢复未命名草稿失败：${String(e)}`, { label: '重试', run: () => openUntitledDraft(key) })
  }
}
