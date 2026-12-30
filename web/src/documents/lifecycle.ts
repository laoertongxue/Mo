import { openModal } from '../ui/modal'
import { gotoTab, closeTab, saveTab, writeDraft } from './actions'
import type { Tab } from '../app/types'
import { tabs, docState } from './session'
import { editTail } from '../editor/session'
import { canClose } from '../save-state'
import { clearDocumentAlert, draftProtectedAt, renderStats } from '../app/status'
import { invoke } from '@tauri-apps/api/core'
import { draftKeyFor } from '../draft-key'
import { rememberPosition } from './position'

export function tabTitle(t: Tab): string {
  return t.path ? t.path.split(/[\\/]/).pop()! : t.draftTitle || '未命名'
}

type SaveChoice = 'save' | 'discard' | 'cancel' | 'keep' | 'trash'

/** 关闭无路径稿时先写完最后一笔。失败时仍留在编辑器，不走丢弃分支。 */
export async function closeDraft(t: Tab, trash: boolean, valid: () => boolean) {
  const key = draftKeyFor(t)
  const revision = t.rev
  if (!valid() || t.path || !await writeDraft(t) || !valid()) return false
  if (!trash) return true
  return queueDraft(key, async () => {
    const entries = await invoke<{ key: string; error?: string }[]>('list_untitled_drafts')
    const entry = entries.find(e => e.key === key)
    if (!valid()) return false
    if (!entry || entry.error) throw new Error('草稿暂时不可读，已暂停移入回收站')
    await invoke('trash_draft', { entry })
    // 回收时新输入不属于被移走的旧版本，必须继续保护。
    t.trashedRevision = revision
    if (!valid() || t.rev !== revision) return false
    clearProtection(t)
    return true
  })
}

/** 有路径稿和本地草稿分别说明关闭结果。 */
export function askSave(name: string, restored = false, untitled = false): Promise<SaveChoice> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    const text = document.createElement('p')
    text.textContent = untitled
      ? `「${name}」还没有保存为文件。保留草稿后可从首页继续编辑，移入回收站后也可以恢复。`
      : restored
        ? `「${name}」恢复的版本还没有写入文件。`
        : `「${name}」有未保存的修改。`
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    box.setAttribute('aria-label', text.textContent)
    const finish = (choice: SaveChoice) => {
      back.remove()
      dispose()
      resolve(choice)
    }
    if (!untitled) text.textContent += ' 选择放弃会清除尚未保存的修改和对应保护草稿。'
    const options: [string, SaveChoice][] = untitled
      ? [['移入回收站', 'trash'], ['取消', 'cancel'], ['另存为', 'save'], ['保留草稿并关闭', 'keep']]
      : [['保存', 'save'], ['放弃未保存的修改', 'discard'], ['取消', 'cancel']]
    box.classList.add('close-draft')
    for (const [label, choice] of options) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      if (choice === 'keep') btn.className = 'confirm-action'
      if (choice === 'trash') btn.className = 'trash-action'
      btn.onclick = () => finish(choice)
      actions.appendChild(btn)
    }
    box.appendChild(text)
    box.appendChild(actions)
    back.appendChild(box)
    document.body.appendChild(back)
    const dispose = openModal(box, () => finish('cancel'), actions.lastElementChild as HTMLButtonElement)
  })
}

export let closePrompt = false

/** 关窗口：等全部标签确认后才处理清理和回收。全部处理完才销毁窗口。 */
export async function onCloseRequested() {
  if (closePrompt || closeTab.busy) return
  closePrompt = true
  const original = tabs.slice()
  const discarded = new Map<Tab, { rev: number; path: string }>()
  const drafts = new Map<Tab, boolean>()
  const ready = () => tabs.length === original.length && original.every(t => {
    const choice = discarded.get(t)
    return tabs.includes(t) && !t.saving && (!choice || choice.path === t.path) &&
      canClose(t, editTail.has(t.id), choice?.rev)
  })
  const pause = () => renderStats('文稿已变化或仍有未保存的编辑，已暂停关闭')
  try {
    for (const t of original) {
      if (!tabs.includes(t)) continue
      // 先等该标签的编辑队列落地，再看 dirty（极快「打字后立刻关窗」不丢最后一笔）。
      if (t.savingDone) await t.savingDone
      await editTail.get(t.id)
      if (t.saving || editTail.has(t.id)) return pause()
      if (!t.dirty) continue
      if (docState.curId !== t.id) await gotoTab(t.id)
      if (!tabs.includes(t) || docState.curId !== t.id || editTail.has(t.id)) return pause()
      if (!t.dirty) continue
      const path = t.path
      const promptRev = t.rev
      const choice = await askSave(tabTitle(t), !!t.restoredPending, !t.path)
      if (choice === 'cancel') return renderStats('已取消关闭窗口')
      if (!tabs.includes(t) || docState.curId !== t.id || t.path !== path ||
          t.rev !== promptRev || editTail.has(t.id)) return pause()
      if (choice === 'save') {
        const ok = await saveTab(t)
        if (!ok) return
      } else {
        if (choice === 'keep' || choice === 'trash') drafts.set(t, choice === 'trash')
        discarded.set(t, { rev: promptRev, path })
      }
    }
    // 处理后一个标签时，前一个标签仍可能发生编辑。取消关窗时保留所有草稿。
    if (!ready()) return pause()
    // 等所有旧写入结束再统一复核，避免等待另一篇时提前删掉第一篇的草稿。
    await Promise.all([...discarded.keys()].map(t => draftTails.get(draftKeyFor(t))))
    if (!ready()) return pause()
    for (const [t, trash] of drafts) {
      if (!await closeDraft(t, trash, ready) || !ready()) return pause()
    }
    await Promise.all([...discarded.keys()].filter(t => !drafts.has(t)).map(t => retireDraft(t, draftKeyFor(t), ready)))
    if (!ready()) return pause()
    rememberPosition()
    await invoke('close_main_window')
  } catch (e) {
    renderStats(`关闭窗口失败：${String(e)}`)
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
  t.protectedRevision = undefined
  draftProtectedAt.delete(t)
  clearDocumentAlert(t, 'draft')
  clearDocumentAlert(t, 'read')
  clearDocumentAlert(t, 'save')
  const banner = document.getElementById('draft-banner')
  if (banner?.dataset.tab === t.id) banner.remove()
}

export function retireDraft(t: Tab, key = draftKeyFor(t), closing?: () => boolean, preserveExisting = false) {
  if (!closing) clearProtection(t)
  return queueDraft(key, async () => {
    if (closing && !closing()) return
    if (t.unresolvedDraft === key || preserveExisting) {
      await invoke('preserve_draft', { key })
      if (t.unresolvedDraft === key) t.unresolvedDraft = undefined
      if (closing && !closing()) return
    }
    return invoke('delete_draft', { key })
  }).catch(e => {
    renderStats(`清理草稿失败：${String(e)}`)
  })
}
