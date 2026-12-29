import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import { docState, cur } from '../documents/session'
import { library, openShelfDoc, refreshFileFilter } from './sidebar'
import { cancelVaultSearch } from './search'
import { editTail, enqueueTabEdit } from '../editor/session'
import { invalidateWikiNotes } from '../editor/completion'
import { updateCrumb, renderStats, reportFailure } from '../app/status'
import type { NoteScan } from '../app/types'
import { refreshBacklinks } from './backlinks'
import { openDoc } from '../documents/open'
import { tagsToFrontMatter } from '../markup-edit'
import { renameCurrentDoc } from '../documents/actions'
import { applyDocumentText, trashCurrentFile } from '../documents/history'
import type { NoteCard } from '../library'
import { settingsPanel, openSettings } from '../settings/controller'

let refreshLibraryGen = 0
let requestedRoot = ''
let pickerGen = 0
let selectedGen = 0
let rootSave = Promise.resolve()
let pendingSavedRoot: string | undefined

export async function refreshLibrary() {
  const gen = ++refreshLibraryGen
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const root = configState.settings.notes_root
  const current = () => gen === refreshLibraryGen && root === configState.settings.notes_root
  if (requestedRoot !== root) {
    requestedRoot = root
    invalidateWikiNotes(root)
    cancelVaultSearch()
  }
  let vault = ''
  if (root) {
    try {
      const canonical = await invoke<string>('canonical_path', { path: root })
      if (!current()) return
      vault = norm(canonical)
    } catch {
      if (!current()) return
      vault = norm(root)
    }
  }
  const p = norm(docState.docPath)
  const folder = vault || (p ? p.slice(0, p.lastIndexOf('/')) : '')
  let scan: NoteScan | undefined
  let failure = ''
  if (folder) {
    try {
      scan = vault
        ? await invoke<NoteScan>('list_notes', { expectedRoot: root })
        : await invoke<NoteScan>('list_folder_notes', { folder })
    } catch (e) {
      if (!current()) return
      failure = String(e).replace(/^Error:\s*/, '') || '读取失败'
    }
  }
  if (!current()) return
  const bits: string[] = []
  if (failure) bits.push(`读笔记库失败：${failure}`)
  if (scan?.truncated) bits.push(`共 ${scan.total_markdown} 篇，书架只显示前 ${scan.notes.length} 篇`)
  if (scan?.skipped_dirs?.length) bits.push(`已跳过 ${scan.skipped_dirs.length} 个无法读取的目录`)

  configState.notesRootCanon = vault
  library.setRoot(folder, vault ? 'vault' : 'folder')
  library.setActive(docState.docPath)
  library.setNotes(scan?.notes ?? [])
  library.setNotice(bits.join('；'))
  invalidateWikiNotes(root)
  refreshFileFilter()
  updateCrumb()
  if (failure) renderStats(`笔记库：${failure}`)
  const newBtn = document.getElementById('shelf-new')
  if (newBtn) {
    const label = vault ? `在笔记库中新建笔记（${vault}）` : '新建未命名文档'
    newBtn.title = label
    newBtn.setAttribute('aria-label', label)
  }
}

export async function pickNotesRoot() {
  const gen = ++pickerGen
  try {
    const path = await invoke<string | null>('pick_notes_root')
    if (!path || gen !== pickerGen) return
    selectedGen = gen
    // 串行落盘，防止较早的保存最后返回并覆盖新选择。
    const save = rootSave.then(async () => {
      if (gen !== selectedGen) return
      cancelVaultSearch()
      await invoke('save_settings', { settings: { ...configState.settings, notes_root: path } })
      pendingSavedRoot = path
    })
    rootSave = save.catch(() => {})
    try {
      await save
    } finally {
      // 若后一笔失败，仍需展示前一笔已成功落盘的库。
      if (gen === selectedGen && pendingSavedRoot !== undefined) {
        configState.settings.notes_root = pendingSavedRoot
        pendingSavedRoot = undefined
        await refreshLibrary()
      }
    }
    if (gen !== pickerGen || configState.settings.notes_root !== path) return
    if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
    renderStats('笔记目录已设置')
    return true
  } catch (e) {
    if (gen !== pickerGen) return
    reportFailure(`选择笔记库失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}

export async function createLibraryNote() {
  try {
    if (!configState.settings.notes_root) {
      await pickNotesRoot()
      if (!configState.settings.notes_root) return
    }
    const path = await invoke<string>('create_note')
    await openDoc(path, true)
    await refreshLibrary()
    renderStats(`已新建笔记：${path}`)
  } catch (e) {
    reportFailure(`新建笔记失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}

/** 设置页「完成」后统一落地标签：改当前文档内存文本（可撤销）+ 立即更新 notes-meta。 */
export async function applyDocTags(
  path: string,
  tags: string[],
  target: { id: string; rev: number } | null = cur(),
): Promise<void> {
  const t = cur()
  if (!target || !t || !path) throw new Error('原文档已关闭，请重新打开设置')
  const { id, rev } = target
  const check = (version: number) => {
    if (cur() !== t || t.id !== id || t.path !== path || docState.docPath !== path || t.rev !== version) {
      throw new Error('原文档已切换、改名或修改，请重新检查标签')
    }
  }
  check(rev)
  const values = [...tags]
  const job = enqueueTabEdit(id, async () => {
    check(rev)
    const text = await invoke<string>('get_document_text', { tab: id })
    check(rev)
    if (editTail.get(id) !== tail) throw new Error('文档正在编辑，请稍后重试')
    const next = tagsToFrontMatter(text, values)
    if (next !== text) await applyDocumentText(t, next, text)
    const version = next === text ? rev : rev + 1
    check(version)
    try {
      await invoke('set_note_meta', { path, tags: values, starred: library.findByPath(path)?.starred ?? false })
    } catch (e) {
      throw new Error(`正文已含标签，笔记库索引更新失败，请检查文件是否在库内：${String(e)}`)
    }
    check(version)
  })
  const tail = editTail.get(id)
  await job
}

async function updateNote(note: NoteCard, patch: { tags?: string[]; starred?: boolean }) {
  try {
    const card = await invoke<NoteCard>('set_note_meta', {
      path: note.path,
      tags: patch.tags ?? note.tags,
      starred: patch.starred ?? note.starred,
    })
    await refreshLibrary()
    library.setActive(docState.docPath || card.path)
    updateCrumb()
    if (settingsPanel.visible) settingsPanel.get().refreshDocTags()
  } catch (e) {
    // 未选笔记库/稿在库外时 set_note_meta 必失败：明确告诉用户原因与下一步，不静默。
    reportFailure(`星标/标签保存失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '选择笔记库',
      run: () => void openSettings('files'),
    })
  }
}

export function showLibraryContextMenu(x: number, y: number, path: string): void {
  const note = library.findByPath(path)
  if (!note) return
  document.querySelector('.lib-ctx-menu')?.remove()
  const menu = document.createElement('div')
  menu.className = 'menu lib-ctx-menu'
  menu.setAttribute('role', 'menu')
  const dismiss = () => {
    menu.remove()
    document.removeEventListener('mousedown', close, true)
  }
  const add = (label: string, run: () => void, danger = false) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.role = 'menuitem'
    b.textContent = label
    if (danger) b.className = 'danger'
    b.onclick = () => {
      dismiss()
      run()
    }
    menu.appendChild(b)
  }
  add('打开', () => openShelfDoc(path))
  add(note.starred ? '取消星标' : '加星标', () => void updateNote(note, { starred: !note.starred }))
  const withNote = async (action: () => Promise<void>) => {
    try {
      const opened = await openDoc(path, true)
      if (!opened.path || cur()?.path !== opened.path) return renderStats('当前文稿已切换，请重新选择笔记')
      await action()
    } catch (e) {
      reportFailure(`无法操作这篇笔记：${String(e)}`)
    }
  }
  add('重命名…', () => void withNote(renameCurrentDoc))
  add('编辑标签…', () => void withNote(() => openSettings('tags')))
  add('移入回收站', () => void withNote(trashCurrentFile), true)
  document.body.appendChild(menu)
  const pad = 8
  const rect = menu.getBoundingClientRect()
  menu.style.left = `${Math.min(x, window.innerWidth - rect.width - pad)}px`
  menu.style.top = `${Math.min(y, window.innerHeight - rect.height - pad)}px`
  const btns = [...menu.querySelectorAll<HTMLButtonElement>('button')]
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      dismiss()
      library.focusActive()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || !btns.length) return
    e.preventDefault()
    const cur = btns.indexOf(document.activeElement as HTMLButtonElement)
    let next = cur < 0 ? 0 : cur
    if (e.key === 'ArrowDown') next = (cur + 1 + btns.length) % btns.length
    else if (e.key === 'ArrowUp') next = (cur - 1 + btns.length) % btns.length
    else if (e.key === 'Home') next = 0
    else next = btns.length - 1
    btns[next]?.focus()
  })
  btns[0]?.focus({ preventScroll: true })
  const close = (ev: Event) => {
    if (ev.target instanceof Node && menu.contains(ev.target)) return
    dismiss()
  }
  document.addEventListener('mousedown', close, true)
}
