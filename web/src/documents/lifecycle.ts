import { gotoTab, closeTab, saveTab } from './actions'
import type { Tab } from '../app/types'
import { tabs } from './session'
import { editTail } from '../editor/session'
import { canClose } from '../save-state'
import { clearDocumentAlert, draftProtectedAt, renderStats } from '../app/status'
import { invoke } from '@tauri-apps/api/core'
import { draftKeyFor } from '../draft-key'

export function tabTitle(t: Tab): string {
  return t.path ? t.path.split(/[\\/]/).pop()! : '未命名'
}

type SaveChoice = 'save' | 'discard' | 'cancel'

/** 保存 / 不保存 / 取消。关标签和关窗口共用。 */
export function askSave(name: string, restored = false, untitled = false): Promise<SaveChoice> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    const text = document.createElement('p')
    text.textContent = untitled
      ? `「${name}」还没有保存位置。`
      : restored
        ? `「${name}」恢复的版本还没有写入文件。`
        : `「${name}」有未保存的修改。`
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    const finish = (choice: SaveChoice) => {
      back.remove()
      resolve(choice)
    }
    for (const [label, choice] of [
      [untitled ? '另存为' : '保存', 'save'],
      ['不保存', 'discard'],
      ['取消', 'cancel'],
    ] as const) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.onclick = () => finish(choice)
      actions.appendChild(btn)
    }
    box.appendChild(text)
    box.appendChild(actions)
    back.appendChild(box)
    document.body.appendChild(back)
  })
}

let closePrompt = false

/** 关窗口：每个脏标签都走同一条三选一。全部处理完才销毁窗口。 */
export async function onCloseRequested() {
  if (closePrompt) return
  closePrompt = true
  const discarded = new Map<Tab, number>()
  try {
    for (const t of [...tabs]) {
      if (!tabs.includes(t)) continue
      await gotoTab(t.id)
      // 先等该标签的编辑队列落地，再看 dirty（极快「打字后立刻关窗」不丢最后一笔）。
      await editTail.get(t.id)
      if (editTail.has(t.id)) return
      if (!t.dirty) continue
      const promptRev = t.rev
      const choice = await askSave(tabTitle(t), !!t.restoredPending, !t.path)
      if (choice === 'cancel') return
      if (choice === 'save') {
        const ok = await saveTab(t)
        if (!ok) return
      } else if (choice === 'discard') {
        discarded.set(t, promptRev)
      }
    }
    // 处理后一个标签时，前一个标签仍可能发生编辑。取消关窗时保留所有草稿。
    if (tabs.some((t) => !canClose(t, editTail.has(t.id), discarded.get(t)))) {
      renderStats('仍有未保存的编辑，已暂停关闭')
      return
    }
    await Promise.all([...discarded.keys()].map(t => retireDraft(t)))
    if (tabs.some(t => !canClose(t, editTail.has(t.id), discarded.get(t)))) return
    await invoke('close_main_window')
  } finally {
    closePrompt = false
  }
}

/** Ctrl+W 关标签（不能在 async 的 keydown 里 await，所以包一层）。 */
export function await_closeTab(id: string) {
  void closeTab(id)
}

// 同键的清理必须排在已发出的写入之后，且不能越过后续编辑的新草稿。
const draftTails = new Map<string, Promise<unknown>>()
export async function queueDraft<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = draftTails.get(key)
  const next = (previous ?? Promise.resolve()).then(work, work)
  draftTails.set(key, next)
  try {
    return await next
  } finally {
    if (draftTails.get(key) === next) draftTails.delete(key)
  }
}

export function clearProtection(t: Tab) {
  draftProtectedAt.delete(t)
  clearDocumentAlert(t, 'draft')
  clearDocumentAlert(t, 'read')
  clearDocumentAlert(t, 'save')
  const banner = document.getElementById('draft-banner')
  if (banner?.dataset.tab === t.id) banner.remove()
}

export function retireDraft(t: Tab, key = draftKeyFor(t)) {
  clearProtection(t)
  return queueDraft(key, () => invoke('delete_draft', { key })).catch(e => {
    renderStats(`清理草稿失败：${String(e)}`)
  })
}
