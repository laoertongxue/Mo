import { offerAutosaveOnce, gotoTab, saveTab } from './actions'
import { proxy } from '../editor/instance'
import { configState } from '../settings/preferences'
import { tabs, docState } from './session'
import { planCadence } from '../save-cadence'
import { invoke } from '@tauri-apps/api/core'
import { draftKeyFor } from '../draft-key'
import { editTail, enqueueTabEdit } from '../editor/session'
import { queueDraft, tabTitle } from './lifecycle'
import type { Tab } from '../app/types'
import { applyDocumentText } from './history'
import { scheduleSpell } from '../editor/spelling'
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

/** 任意编辑后调用：记首次变脏；后续按键只确保定时器在走，不重置周期间隔。 */
export function scheduleIdle() {
  if (!tabs.some((t) => t.dirty)) return
  if (cadenceFirstDirtyAt === 0) cadenceFirstDirtyAt = performance.now()
  armSaveCadence()
}

export function cadenceInput(dirty: boolean) {
  return {
    dirty,
    composing: proxy.ime.isComposing,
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

async function writeDraft(t: Tab) {
  const key = draftKeyFor(t)
  const savedAt = t.savedAt
  const active = () => tabs.includes(t) && t.savedAt === savedAt && t.dirty && draftKeyFor(t) === key
  await queueDraft(key, async () => {
    if (!active()) return
    try {
      const text = await invoke<string>('get_document_text', { tab: t.id })
      if (!active()) return
      await invoke('write_draft', { key, path: t.path, title: tabTitle(t), text })
    } catch (e) {
      if (!active()) return
      const last = draftProtectedAt.get(t)
      const when = last ? new Date(last).toLocaleString() : '本次尚未成功'
      documentAlert(t, 'draft', `草稿保护失败：${String(e)}。上次成功：${when}`, () => writeDraft(t))
      return
    }
    if (!active()) return
    draftProtectedAt.set(t, Date.now())
    clearDocumentAlert(t, 'draft')
    if (t.id === docState.curId) updateDirtyUI()
  })
}

async function writeDrafts() {
  await Promise.all(tabs.filter(t => t.dirty).map(writeDraft))
}

export async function maybeOfferDraft(t: Tab) {
  if (!t.path) return
  const key = draftKeyFor(t)
  const rev = t.rev
  const savedAt = t.savedAt
  const valid = () => tabs.includes(t) && t.savedAt === savedAt && draftKeyFor(t) === key && t.rev === rev && !t.dirty && !editTail.has(t.id)
  await queueDraft(key, async () => {
    if (!valid()) return
    try {
      const draft = await invoke<{ text: string; newer: boolean; mtime_ms: number } | null>('read_draft', { key })
      if (!valid()) return
      clearDocumentAlert(t, 'read')
      if (draft?.newer && draft.text !== undefined) {
        const current = await invoke<string>('get_document_text', { tab: t.id })
        if (!valid()) return
        if (current !== draft.text) {
          showDraftBanner(t, draft.text, draft.mtime_ms)
          return
        }
        await invoke('delete_draft', { key })
      }
      offerAutosaveOnce()
    } catch (e) {
      if (valid()) documentAlert(t, 'read', '检查草稿失败：' + String(e), () => maybeOfferDraft(t))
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
  msg.textContent = `${tabTitle(t)} 有一份更新的草稿，还没写入文件。`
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
        await applyDocumentText(t, text)
        t.restoredPending = true
        if (mtime) draftProtectedAt.set(t, mtime)
        scheduleIdle()
      })
    })().catch(e => {
      if (valid()) documentAlert(t, 'read', `恢复草稿失败：${String(e)}`, () => maybeOfferDraft(t))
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
  drop.onclick = () => {
    bar!.remove()
    offerAutosaveOnce()
    void queueDraft(key, async () => {
      if (valid() && !editTail.has(t.id)) await invoke('delete_draft', { key })
    }).catch(e => reportFailure(`丢弃草稿失败：${String(e)}`))
  }
  bar.append(title, msg, restore, later, drop)
}

async function runIdle() {
  if (idleRunning) return
  const plan = planCadence(performance.now(), cadenceInput(tabs.some((t) => t.dirty)))
  if (!plan.draft && !plan.autosave) return armSaveCadence()
  idleRunning = true
  try {
    if (plan.draft) {
      await writeDrafts()
      cadenceLastDraftAt = performance.now()
    }
    if (plan.autosave) {
      await runAutosave()
      cadenceLastAutosaveAt = performance.now()
    }
    scheduleSpell()
  } finally {
    idleRunning = false
    armSaveCadence()
  }
}

/** 定时到了：把所有**脏**标签存盘（没路径的新文档跳过——存不了）。 */
async function runAutosave() {
  let saved = 0
  for (const t of tabs) {
    if (!t.dirty || !t.path) continue
    if (await saveTab(t)) saved++
  }
  if (saved > 0) renderStats(`已自动保存 ${saved} 个文档`)
}
