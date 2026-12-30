import { offerAutosaveOnce, gotoTab, saveTab } from './actions'
import { proxy } from '../editor/instance'
import { configState } from '../settings/preferences'
import { tabs, docState } from './session'
import { planCadence } from '../save-cadence'
import { invoke } from '@tauri-apps/api/core'
import { draftKeyFor } from '../draft-key'
import { askInApp } from '../ui/dialogs'
import { editTail, enqueueTabEdit, editorState } from '../editor/session'
import { queueDraft, tabTitle } from './lifecycle'
import type { Tab } from '../app/types'
import { applyDocumentText } from './history'
import { scheduleSpellSoon } from '../editor/spelling'
import { clearDocumentAlert, documentAlert, draftProtectedAt, reportFailure, renderStats, updateDirtyUI } from '../app/status'

// --- 自动保存 -----------------------------------------------------------

/** 自动保存定时器（0 = 没在跑）。 */
export let autosaveTimer = 0
/** 定时器当前的间隔（秒）——变了才重建，免得叠加多个定时器。 */
export let autosaveSecs = 0

/**
 * 按设置重建自动保存定时器。
 *
 * 上限 3600 秒：Rust 侧 `Settings::sanitize` 也钳到 3600，两边口径一致。
 */
export function applyAutosave() {
  autosaveSecs = Math.min(3600, Math.max(0, Math.floor(configState.settings.autosave_secs || 0)))
  armSaveCadence()
}

export let cadenceFirstDirtyAt = 0
let cadenceLastDraftAt = 0
let idleRunning = false
export let cadenceLastAutosaveAt = 0

// 第一笔已提交编辑尽快保护，之后停笔 250 ms 合并一次，连续输入最长 1 s。
// 用每个标签自己的版本号，避免一直在前台写的文稿饿死后台标签。
type Checkpoint = { rev: number; start: number; timer: number; attempted: boolean; saving?: Promise<void>; pending: boolean }
const checkpoints = new WeakMap<Tab, Checkpoint>()
function stateFor(t: Tab): Checkpoint {
  let state = checkpoints.get(t)
  if (!state) {
    state = { rev: -1, start: 0, timer: 0, attempted: false, pending: false }
    checkpoints.set(t, state)
  }
  return state
}

// 自动保护最多一笔在写、一笔待取最新版本。手动重试、关闭和回收仍走原来的同键串行队列。
function protect(t: Tab): Promise<void> {
  const state = stateFor(t)
  if (state.saving) {
    state.pending = true
    return state.saving
  }
  state.saving = (async () => {
    do {
      state.pending = false
      if (!tabs.includes(t) || !t.dirty || t.protectedRevision === t.rev) break
      if (t.id === docState.curId && (proxy.ime.isComposing || editorState.srcComposing)) {
        clearTimeout(state.timer)
        state.timer = window.setTimeout(() => void protect(t), 100)
        break
      }
      const rev = t.rev
      state.attempted = true
      await writeDraft(t)
      if (t.rev === rev) break
    } while (state.pending)
  })().finally(() => { state.saving = undefined })
  return state.saving
}

function checkpoint(t: Tab) {
  const state = stateFor(t)
  if (state.rev === t.rev) return
  const now = performance.now()
  state.rev = t.rev
  state.start ||= now
  clearTimeout(state.timer)
  const flush = () => {
    if (!tabs.includes(t) || !t.dirty) { checkpoints.delete(t); return }
    state.start = 0
    if (t.protectedRevision !== t.rev) void protect(t)
  }
  state.timer = window.setTimeout(flush, !state.attempted ? 0 : Math.min(250, Math.max(0, state.start + 1000 - now)))
}

/** 任意编辑后调用：记首次变脏；后续按键只确保定时器在走，不重置周期间隔。 */
export function scheduleIdle() {
  for (const t of tabs) if (t.dirty) checkpoint(t)
  if (!tabs.some((t) => t.dirty)) return
  if (cadenceFirstDirtyAt === 0) cadenceFirstDirtyAt = performance.now()
  armSaveCadence()
}

export function cadenceInput(dirty: boolean) {
  return {
    dirty,
    composing: proxy.ime.isComposing || editorState.srcComposing,
    firstDirtyAt: cadenceFirstDirtyAt,
    lastDraftAt: cadenceLastDraftAt,
    lastAutosaveAt: cadenceLastAutosaveAt,
    autosaveSecs,
  }
}

/** 按 planCadence 排下一次检查：草稿 10s 一写，自动保存每 N 秒一写；干净时清空起点。 */
export function armSaveCadence() {
  clearTimeout(autosaveTimer)
  autosaveTimer = 0
  if (idleRunning) return
  const now = performance.now()
  const dirty = tabs.some((t) => t.dirty)
  if (!dirty) {
    for (const t of tabs) {
      const state = checkpoints.get(t)
      if (state) clearTimeout(state.timer)
      checkpoints.delete(t)
    }
    cadenceFirstDirtyAt = 0
    cadenceLastDraftAt = 0
    cadenceLastAutosaveAt = 0
    return
  }
  if (cadenceFirstDirtyAt === 0) cadenceFirstDirtyAt = now
  const plan = planCadence(now, cadenceInput(true))
  if (plan.waitMs === null) return
  const delay = plan.draft || plan.autosave ? 0 : Math.max(50, plan.waitMs)
  autosaveTimer = window.setTimeout(() => {
    autosaveTimer = 0
    void runIdle()
  }, delay)
}

export async function writeDraft(t: Tab) {
  const key = draftKeyFor(t)
  const savedAt = t.savedAt
  const active = () => tabs.includes(t) && t.savedAt === savedAt && t.dirty && draftKeyFor(t) === key
  return queueDraft(key, async () => {
    if (!active()) return false
    const revision = t.rev
    if (t.trashedRevision === revision) return false
    try {
      if (t.unresolvedDraft === key) {
        await invoke('preserve_draft', { key })
        t.unresolvedDraft = undefined
        if (!active()) return
      }
      await invoke('write_draft', { tab: t.id, key, path: t.path, title: tabTitle(t) })
    } catch (e) {
      if (!active()) return
      const last = draftProtectedAt.get(t)
      const when = last ? new Date(last).toLocaleString() : '本次尚未成功'
      documentAlert(t, 'draft', `草稿保护失败：${String(e)}。上次成功：${when}`, async () => active() && writeDraft(t))
      return
    }
    if (!active()) return false
    t.protectedRevision = revision
    draftProtectedAt.set(t, Date.now())
    clearDocumentAlert(t, 'draft')
    if (t.id === docState.curId) updateDirtyUI()
    return t.rev === revision
  })
}

async function writeDrafts() {
  await Promise.all(tabs.filter(t => t.dirty && t.protectedRevision !== t.rev).map(protect))
}

export async function maybeOfferDraft(t: Tab) {
  if (!t.path) return
  const key = draftKeyFor(t)
  const rev = t.rev
  const savedAt = t.savedAt
  const valid = () => tabs.includes(t) && t.savedAt === savedAt && draftKeyFor(t) === key && t.rev === rev && !t.dirty && !editTail.has(t.id)
  await queueDraft(key, async () => {
    if (!tabs.includes(t) || draftKeyFor(t) !== key) return
    t.unresolvedDraft = key
    try {
      const draft = await invoke<{ path: string; text: string; newer: boolean; mtime_ms: number } | null>('read_draft', { key })
      if (!draft) t.unresolvedDraft = undefined
      else if (draft.path !== t.path) throw new Error('草稿路径与文稿不符，请从欢迎页单独恢复')
      if (!valid()) return
      clearDocumentAlert(t, 'read')
      if (draft && draft.text !== undefined) {
        const current = await invoke<string>('get_document_text', { tab: t.id })
        if (!valid()) return
        if (current !== draft.text) {
          if (t.id === docState.curId) showDraftBanner(t, draft.text, draft.mtime_ms)
          return
        }
        t.unresolvedDraft = undefined
        await invoke('delete_draft', { key })
      }
      offerAutosaveOnce()
    } catch (e) {
      if (valid()) documentAlert(t, 'read', '检查草稿失败：' + String(e), async () => valid() && maybeOfferDraft(t))
    }
  })
}

/** 提示条挂编辑器顶栏下方（不能进横向 #workarea，否则会变成左侧一列）。 */
function bannerHost(): HTMLElement {
  return document.getElementById('mainpane') || document.body
}
export function insertBanner(bar: HTMLElement): void {
  const docbar = document.getElementById('docbar')
  const host = bannerHost()
  if (docbar && docbar.parentElement === host) host.insertBefore(bar, docbar.nextSibling)
  else host.prepend(bar)
}

function showDraftBanner(t: Tab, text: string, mtime: number): void {
  const key = draftKeyFor(t)
  const rev = t.rev
  const savedAt = t.savedAt
  const valid = () => tabs.includes(t) && t.savedAt === savedAt && draftKeyFor(t) === key && t.rev === rev && !t.dirty
  document.getElementById('autosave-ask')?.remove()
  let bar = document.getElementById('draft-banner')
  if (!bar) {
    bar = document.createElement('div')
    bar.id = 'draft-banner'
    insertBanner(bar)
  }
  bar.dataset.tab = t.id
  bar.replaceChildren()
  const msg = document.createElement('span')
  const title = document.createElement('strong')
  title.textContent = '恢复草稿'
  msg.textContent = `${tabTitle(t)} 有一份与磁盘不同的草稿。恢复后需手动保存。`
  const restore = document.createElement('button')
  restore.type = 'button'
  restore.textContent = '恢复'
  restore.onclick = () => {
    bar!.remove()
    offerAutosaveOnce()
    void (async () => {
      if (t.id !== docState.curId) await gotoTab(t.id)
      await enqueueTabEdit(t.id, async () => {
        if (!valid()) return renderStats('文档已变化，未覆盖当前编辑')
        // 保留同键持久副本，直到下一次原子写入或正式保存。
        await applyDocumentText(t, text, undefined, valid)
        t.unresolvedDraft = undefined
        t.restoredPending = true
        if (mtime) draftProtectedAt.set(t, mtime)
        scheduleIdle()
      })
    })().catch(e => {
      if (valid()) documentAlert(t, 'read', `恢复草稿失败：${String(e)}`, async () => valid() && maybeOfferDraft(t))
    })
  }
  const later = document.createElement('button')
  later.type = 'button'
  later.textContent = '以后再说'
  later.onclick = () => {
    bar!.remove()
    offerAutosaveOnce()
  }
  const drop = document.createElement('button')
  drop.type = 'button'
  drop.textContent = '丢弃'
  drop.onclick = async () => {
    if (!(await askInApp('丢弃这份未保存的草稿？此操作无法撤销。', '丢弃草稿')) || !valid()) return
    bar!.remove()
    offerAutosaveOnce()
    void queueDraft(key, async () => {
      if (valid() && !editTail.has(t.id)) {
        await invoke('delete_draft', { key })
        t.unresolvedDraft = undefined
      }
    }).catch(e => reportFailure(`丢弃草稿失败：${String(e)}`))
  }
  bar.append(title, msg, restore, later, drop)
}

async function runIdle() {
  if (idleRunning) return
  const started = performance.now()
  const plan = planCadence(started, cadenceInput(tabs.some((t) => t.dirty)))
  if (!plan.draft && !plan.autosave) return armSaveCadence()
  idleRunning = true
  try {
    // 以触发时间为基准，避免每个周期都累加整次文件写入的耗时。
    if (plan.draft) cadenceLastDraftAt = started
    if (plan.autosave) cadenceLastAutosaveAt = started
    await Promise.all([plan.draft && writeDrafts(), plan.autosave && runAutosave()])
    scheduleSpellSoon()
  } finally {
    idleRunning = false
    armSaveCadence()
  }
}

/** 定时到了：把所有**脏**标签存盘（没路径的新文档跳过——存不了）。 */
async function runAutosave() {
  let saved = 0
  for (const t of tabs) {
    if (!t.dirty || !t.path || t.restoredPending || t.unresolvedDraft) continue
    if (await saveTab(t, true, undefined, true)) saved++
  }
  if (saved > 0) renderStats(`已自动保存 ${saved} 个文档`)
}
