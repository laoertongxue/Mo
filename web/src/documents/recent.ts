import { askInApp } from '../ui/dialogs'
import { openRecentDocument, updateTitle } from './actions'
import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import type { Tab } from '../app/types'
import { draftKeyFor, pickReusableUntitledTab } from '../draft-key'
import { tabs, docState } from './session'
import { gotoTab, renderTabBar } from './tabs'
import { createEmptyTab } from './open'
import { applyDocumentText, trashPanel } from './history'
import { clearClosedTabs, recordTabClose } from '../command-preferences'
import { queueDraft } from './lifecycle'
import { proxy } from '../editor/instance'
import { srcMode } from '../app/dom'
import { reportFailure, draftProtectedAt, updateDirtyUI, updateCrumb } from '../app/status'
import { editorState, editTail, enqueueTabEdit } from '../editor/session'
import { scheduleIdle } from './drafts'
import { updateWelcome } from '../app/welcome'
import { forgetPosition } from './position'

type DraftEntry = { key: string; title: string; path: string; mtime_ms: number; revision: string; error?: string }

async function readListedDraft(entry: DraftEntry) {
  const draft = await invoke<{ text: string; path: string; title: string; mtime_ms: number } | null>('read_draft', { key: entry.key })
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
let clearing = false

async function removeFromRecent(snapshot: string[], path?: string) {
  const settings = configState.settings
  const original = settings.recent
  if (original.length !== snapshot.length || original.some((p, i) => p !== snapshot[i]))
    throw new Error('最近打开列表已变化，请重新确认')
  const next = path ? original.filter(p => p !== path) : []
  settings.recent = next
  try {
    await invoke('save_settings', { settings })
  } catch (err) {
    if (settings.recent === next) settings.recent = original
    throw err
  }
  if (path) recordTabClose(path, 'trash', true)
  else clearClosedTabs()
  forgetPosition(path)
  try {
    if (!path || sessionStorage.getItem('md-path') === path) sessionStorage.removeItem('md-path')
  } catch {
    reportFailure('记录已移除，无法清理窗口缓存')
  }
  await invoke('refresh_app_menu').catch(() => reportFailure('记录已移除，菜单将在重启后刷新'))
}

function draftIsOpen(d: DraftEntry) {
  return tabs.some(t => draftKeyFor(t) === d.key || (!!d.path && t.path === d.path))
}

function draftDate(time: number) {
  return time ? new Date(time).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }) : ''
}

export async function fillWelcomeRecent(): Promise<void> {
  const host = document.getElementById('welcome-recent')
  if (!host) return
  const gen = ++welcomeFill
  host.replaceChildren()
  const recent = configState.prefs.recordRecent && !configState.settings.recent_hidden
    ? [...configState.settings.recent] : []
  const paths = recent.slice(0, 5).map((path, index) => ({ path, index }))
  let drafts: DraftEntry[] = []
  try {
    drafts = await invoke('list_untitled_drafts')
  } catch (e) {
    if (gen === welcomeFill) reportFailure(`读取草稿列表失败：${String(e)}`, { label: '重试', run: fillWelcomeRecent })
  }
  if (gen !== welcomeFill) return
  host.replaceChildren()
  if (!paths.length && !drafts.length) return
  function heading(title: string, label: string, action: () => void, disabled = false) {
    const header = document.createElement('div')
    header.className = 'welcome-list-head'
    const h = document.createElement('h2')
    h.textContent = title
    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'welcome-clear'
    clear.textContent = '清除'
    clear.title = label
    clear.setAttribute('aria-label', label)
    clear.disabled = disabled
    clear.onclick = action
    header.append(h, clear)
    return header
  }
  const current = () => gen === welcomeFill && !!host?.isConnected
  async function run(work: () => Promise<string>, recovered = false) {
    if (!host || clearing || !current()) return
    clearing = true
    host.inert = true
    let message = ''
    try {
      message = await work()
    } catch (err) {
      message = `操作未完成：${String(err)}`
    } finally {
      clearing = false
      host.inert = false
    }
    if (!current()) return
    await fillWelcomeRecent()
    if (welcomeFill !== gen + 1) return
    const feedback = document.createElement('div')
    feedback.className = 'welcome-feedback'
    feedback.setAttribute('role', 'status')
    feedback.textContent = message
    if (recovered) {
      const show = document.createElement('button')
      show.type = 'button'
      show.textContent = '查看回收站'
      show.onclick = () => void trashPanel.get().show()
      feedback.appendChild(show)
    }
    host.prepend(feedback)
    if (document.activeElement === document.body) {
      feedback.tabIndex = -1
      feedback.focus({ preventScroll: true })
    }
  }

  const eligible = drafts.filter(d => !d.error && !draftIsOpen(d))
  async function discard(entries: DraftEntry[], all = false) {
    if (!entries.length || clearing || !current()) return
    const target = all ? `这 ${entries.length} 份未保存草稿` : `草稿「${entries[0].path || entries[0].title || '未命名'}」`
    const keep = all && entries.length < drafts.length ? '已打开或无法读取的草稿会保留。' : ''
    if (!await askInApp(`将${target}移入墨的回收站？可从回收站恢复，不会删除原文件。${keep}`, '移入回收站')) return
    await run(async () => {
      let moved = 0
      let failure = ''
      for (const entry of entries) {
        if (!current()) break
        try {
          await queueDraft(entry.key, async () => {
            if (!current() || draftIsOpen(entry)) throw new Error('文稿已打开或列表已变化')
            await invoke('trash_draft', { entry })
          })
          moved++
        } catch (err) {
          failure ||= String(err)
        }
      }
      const left = entries.length - moved
      return `${moved} 份草稿已移入回收站` + (left ? `，${left} 份未移动。${failure}` : '')
    }, true)
  }
  if (drafts.length) host.append(heading('未保存草稿', '清除未保存草稿', () => void discard(eligible, true), !eligible.length))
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
    if (d.path || d.mtime_ms) {
      const source = document.createElement('small')
      source.textContent = d.path.split(/[\\/]/).at(-2) || draftDate(d.mtime_ms)
      b.append(source)
    }
    b.title = d.path ? `恢复为未命名副本，保留原稿 · ${d.path}` : `恢复草稿 · ${draftDate(d.mtime_ms)}`
    b.onclick = () => void openUntitledDraft(d)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'welcome-recent-del'
    del.textContent = '×'
    del.disabled = draftIsOpen(d)
    del.title = del.disabled ? '请在打开的文稿中处理' : '移入墨的回收站'
    del.setAttribute('aria-label', `丢弃草稿：${d.title || '未命名'}`)
    del.onclick = () => void discard([d])
    row.append(b, del)
    host.appendChild(row)
  }
  if (paths.length) host.append(heading('最近打开', '清除最近打开记录', async () => {
    if (!await askInApp(`清除本机全部 ${recent.length} 条最近打开记录？不会删除文件、草稿或历史版本。`, '清除记录')) return
    await run(async () => {
      await removeFromRecent(recent)
      return '已清除最近打开记录，文件仍在原处'
    })
  }))
  for (const { path, index } of paths) {
    const row = document.createElement('div')
    row.className = 'welcome-recent-row'
    const b = document.createElement('button')
    b.type = 'button'
    const name = document.createElement('span')
    name.textContent = path.split(/[\\/]/).pop() || path
    const folder = document.createElement('small')
    folder.textContent = path.split(/[\\/]/).at(-2) || ''
    b.append(name, folder)
    b.title = path
    b.onclick = () => openRecentDocument(index)
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'welcome-recent-del'
    remove.textContent = '×'
    remove.title = '仅从最近打开中移除，不删除文件'
    remove.setAttribute('aria-label', `移除最近记录：${name.textContent}`)
    remove.onclick = () => void run(async () => {
      await removeFromRecent(recent, path)
      return '已移除这条记录，文件仍在原处'
    })
    row.append(b, remove)
    host.appendChild(row)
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
      if (reuse) {
        t.draftKeyOverride = key
        if (draft.title && draft.title !== '未命名') t.draftTitle = draft.title
      }
      const target = draftKeyFor(t)
      const valid = () => empty() && draftKeyFor(t) === target
      try {
        await enqueueTabEdit(t.id, () => applyDocumentText(t, draft.text, undefined, valid))
      } catch (e) {
        if (reuse && !t.dirty && t.draftKeyOverride === key) {
          t.draftKeyOverride = undefined
          t.draftTitle = undefined
        }
        throw e
      }
      // 正文和空白占位稿相同时，applyDocumentText 不会产生编辑，仍须恢复草稿元数据。
      if (!draft.text && !t.dirty) {
        t.rev++
        t.dirty = true
        if (docState.curId === t.id) docState.dirty = true
        renderTabBar()
      }
      t.restoredPending = true
      if (reuse && draft.mtime_ms) {
        t.protectedRevision = t.rev
        draftProtectedAt.set(t, draft.mtime_ms)
      }
      scheduleIdle()
      if (docState.curId !== t.id) return
      updateWelcome(true)
      updateTitle()
      updateCrumb()
      updateDirtyUI()
      const input = editorState.viewMode === 'source' ? srcMode : proxy.ta
      input.focus({ preventScroll: true })
    })
  } catch (e) {
    reportFailure(`恢复草稿失败：${String(e)}`, { label: '刷新列表', run: fillWelcomeRecent })
  }
}
