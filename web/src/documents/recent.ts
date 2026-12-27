import { askInApp } from '../ui/dialogs'
import { openRecentDocument } from './actions'
import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import type { Tab } from '../app/types'
import { draftKeyFor, pickReusableUntitledTab } from '../draft-key'
import { tabs, docState } from './session'
import { gotoTab } from './tabs'
import { createEmptyTab } from './open'
import { applyDocumentText } from './history'
import { queueDraft } from './lifecycle'
import { reportFailure, draftProtectedAt } from '../app/status'
import { editTail, enqueueTabEdit } from '../editor/session'
import { scheduleIdle } from './drafts'
import { updateWelcome } from '../app/welcome'

type DraftEntry = { key: string; title: string; path: string; mtime_ms: number; error?: string }

async function readListedDraft(entry: DraftEntry) {
  const draft = await invoke<{ text: string; path: string; mtime_ms: number } | null>('read_draft', { key: entry.key })
  if (!draft) throw new Error('这份草稿已不存在')
  if (draft.path !== entry.path || draft.mtime_ms !== entry.mtime_ms)
    throw new Error('草稿已变化，请刷新列表后重试')
  return draft
}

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
  let drafts: DraftEntry[] = []
  try {
    drafts = await invoke('list_untitled_drafts')
  } catch (e) {
    if (gen === welcomeFill) reportFailure(`读取草稿列表失败：${String(e)}`, { label: '重试', run: fillWelcomeRecent })
  }
  if (gen !== welcomeFill) return
  host.replaceChildren()
  if (!paths.length && !drafts.length) return
  function heading(title: string) {
    const h = document.createElement('h2')
    h.textContent = title
    return h
  }
  if (drafts.length) host.append(heading('未保存草稿'))
  for (const d of drafts) {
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
    const label = document.createElement('span')
    label.textContent = d.title || '未命名'
    b.append(label)
    if (d.path) {
      const source = document.createElement('small')
      source.textContent = d.path
      b.append(source)
    }
    b.title = d.path ? `恢复为未命名副本，保留原稿 · ${d.path}` : '恢复这份未保存草稿'
    b.onclick = () => void openUntitledDraft(d)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'welcome-recent-del'
    del.textContent = '丢弃'
    del.title = '丢弃这份草稿'
    del.setAttribute('aria-label', `丢弃草稿：${d.title || '未命名'}`)
    del.onclick = async () => {
      const ok = await askInApp(`丢弃草稿「${d.path || d.title || '未命名'}」？丢弃后无法恢复。`, '丢弃草稿')
      if (!ok || gen !== welcomeFill || !del.isConnected) return
      void queueDraft(d.key, async () => {
        await readListedDraft(d)
        if (tabs.some(t => draftKeyFor(t) === d.key)) throw new Error('文稿已打开，请在对应标签中处理')
        await invoke('delete_draft', { key: d.key })
      })
        .then(async () => {
          if (gen !== welcomeFill) return
          await fillWelcomeRecent()
          if (document.activeElement === document.body) {
            (host.querySelector('button') ?? document.querySelector<HTMLButtonElement>('[data-welcome="new"]'))?.focus()
          }
        })
        .catch(e => reportFailure(`丢弃草稿失败：${String(e)}`))
    }
    row.append(b, del)
    host.appendChild(row)
  }
  if (paths.length) host.append(heading('最近打开'))
  for (const { path, index } of paths) {
    const b = document.createElement('button')
    b.type = 'button'
    const name = document.createElement('span')
    name.textContent = path.split(/[\\/]/).pop() || path
    const folder = document.createElement('small')
    folder.textContent = path.split(/[\\/]/).at(-2) || ''
    b.append(name, folder)
    b.title = path
    b.onclick = () => openRecentDocument(index)
    host.appendChild(b)
  }
}

async function openUntitledDraft(entry: DraftEntry): Promise<void> {
  const { key } = entry
  try {
    await queueDraft(key, async () => {
      const existing = tabs.find(t => !t.path && draftKeyFor(t) === key)
      if (existing) return gotoTab(existing.id)
      const draft = await readListedDraft(entry)
      const t: Tab = pickReusableUntitledTab(tabs) ?? (await createEmptyTab()).tab
      if (t.id !== docState.curId) await gotoTab(t.id)
      const empty = () => tabs.includes(t) && !t.dirty && !t.path && !t.blocks.length && !t.restoredPending
      if (!empty() || t.draftKeyOverride || editTail.has(t.id))
        throw new Error('目标标签已变化，请重试')
      // 路径稿（包括元数据损坏的 p 键）只取正文，不占用原文件的草稿键。
      const reuse = !draft.path && key.startsWith('untitled-')
      if (reuse) t.draftKeyOverride = key
      const target = draftKeyFor(t)
      const valid = () => empty() && draftKeyFor(t) === target
      try {
        await enqueueTabEdit(t.id, () => applyDocumentText(t, draft.text, undefined, valid))
      } catch (e) {
        if (reuse && !t.dirty && t.draftKeyOverride === key) t.draftKeyOverride = undefined
        throw e
      }
      t.restoredPending = true
      if (reuse && draft.mtime_ms) draftProtectedAt.set(t, draft.mtime_ms)
      scheduleIdle()
      updateWelcome(true)
    })
  } catch (e) {
    reportFailure(`恢复草稿失败：${String(e)}`, { label: '刷新列表', run: fillWelcomeRecent })
  }
}
