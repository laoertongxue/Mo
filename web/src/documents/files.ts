import { openModal } from '../ui/modal'
import { writeDraft } from './drafts'
import { queueDraft } from './lifecycle'
import { docState, cur } from './session'
import { renderStats, reportFailure, docChars, updateCrumb, updateDocInfo } from '../app/status'
import { srcMode } from '../app/dom'
import { proxy } from '../editor/instance'
import { editTabTitle } from '../ui/tabs'
import { documentName } from '../document-title'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { revealPhrase } from '../app/help'
import { askText } from '../ui'
import { invoke } from '@tauri-apps/api/core'
import { readingViews, rememberReading } from '../settings/reading'
import { forgetPosition, rememberPosition } from './position'
import { configState, savePrefs } from '../settings/preferences'
import { draftKeyForPath } from '../draft-key'
import { updateTitle } from './save'
import { renderTabBar } from './tabs'
import { rememberRecent } from './recent'
import { refreshLibrary } from '../library/notes'
import { refreshBacklinks } from '../library/backlinks'
import { applyPrefs } from '../app/sidebar'
import { editorState } from '../editor/session'
import { openDoc } from './open'
import { updateWelcome } from '../app/welcome'

export async function revealInFinder(): Promise<void> {
  if (!docState.docPath) {
    renderStats('请先保存文档')
    return
  }
  try {
    await revealItemInDir(docState.docPath)
    renderStats(revealPhrase)
  } catch (e) {
    reportFailure(`${revealPhrase}失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}

export async function copyDocPath(): Promise<void> {
  if (!docState.docPath) {
    renderStats('请先保存文档')
    return
  }
  try {
    await navigator.clipboard.writeText(docState.docPath)
    renderStats('已复制路径')
  } catch (e) {
    renderStats(`复制失败：${String(e)}`)
  }
}

export async function renameCurrentDoc(inline = false): Promise<void> {
  const t = cur()
  if (!t || t.saving || proxy.ime.isComposing || editorState.srcComposing) return
  const current = t.path ? documentName(t) : t.draftTitle ?? ''
  const original = t.path
  const tab = document.querySelector<HTMLElement>('#tabs .tab.cur')
  if (tab?.querySelector('.tab-title-input')) return
  const next = tab && (inline || !original)
    ? await editTabTitle(tab, current, !original, () => {
        if (cur() !== t) return
        const source = editorState.viewMode === 'source' || (editorState.viewMode === 'split' && editorState.splitLastSource)
        const body = source ? srcMode : proxy.ta
        body.focus({ preventScroll: true })
      })
    : await askText('新文件名', current, '重命名')
  if (next == null) return
  const name = next.trim()
  if (name === current || t.saving) return
  if (cur() !== t || t.path !== original) return renderStats('当前文稿已变化，已取消重命名')
  if (!original) {
    t.draftTitle = name || undefined
    // 主动命名也是一次草稿编辑，即使正文为空也要保留标题。
    t.dirty = docState.dirty = true
    t.rev++
    updateTitle()
    updateCrumb()
    renderTabBar()
    await writeDraft(t)
    return
  }
  if (!name) return
  if (t.unresolvedDraft) return renderStats('请先处理待恢复的草稿，再重命名')
  try {
    const p = await invoke<string>('rename_document', { tab: t.id, newName: name })
    const oldPath = t.path
    t.path = p
    if (oldPath && oldPath !== p) {
      delete readingViews[oldPath]
      if (configState.prefs.recordRecent) {
        configState.settings.recent = [p, ...configState.settings.recent.filter((x) => x !== oldPath && x !== p)].slice(
          0,
          20,
        )
        void invoke('save_settings', { settings: configState.settings })
      }
    }
    if (t.id === docState.curId) docState.docPath = p
    if (configState.prefs.recordRecent) sessionStorage.setItem('md-path', p)
    rememberReading(p, t.reading)
    if (oldPath && oldPath !== p) forgetPosition(oldPath)
    rememberPosition(t)
    // 在新位置保护成功前保留旧键，失败时仍可从欢迎页恢复。
    if (oldPath && oldPath !== p && t.dirty) {
      const oldKey = draftKeyForPath(oldPath)
      if (oldKey !== draftKeyForPath(p)) {
        t.unresolvedDraft = draftKeyForPath(p)
        if (await writeDraft(t)) {
          void queueDraft(oldKey, () => invoke('delete_draft', { key: oldKey }))
            .catch(e => reportFailure(`旧草稿未清理：${String(e)}`))
        }
      }
    }
    updateTitle()
    updateCrumb()
    renderTabBar()
    rememberRecent(p)
    await refreshLibrary()
    if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
    renderStats(`已重命名 · ${p.split(/[\\/]/).pop()}`)
  } catch (e) {
    renderStats(`重命名失败：${String(e)}`)
  }
}

export function toggleStatusbar(): void {
  configState.prefs.showStatusbar = !configState.prefs.showStatusbar
  savePrefs()
  applyPrefs()
  renderStats(configState.prefs.showStatusbar ? '状态栏：开' : '状态栏：关')
}

export function showWordCount(): void {
  const chars = docChars()
  const blocks = typeof editorState.v !== 'undefined' ? editorState.v.metaCount() : 0
  const name = documentName(cur())
  if (document.getElementById('wordcount-pop')) return
  updateDocInfo()
  const back = document.createElement('div')
  back.id = 'wordcount-pop'
  back.className = 'modal-back'
  const box = document.createElement('div')
  box.className = 'modal-box'
  const title = document.createElement('h2')
  title.textContent = '字数统计'
  const p = document.createElement('p')
  p.textContent = name
  const metrics = document.createElement('dl')
  for (const [label, value] of [['字数', chars], ['内容块', blocks]] as const) {
    const pair = document.createElement('div')
    const term = document.createElement('dt')
    term.textContent = label
    const count = document.createElement('dd')
    count.textContent = value.toLocaleString('zh-CN')
    pair.append(term, count)
    metrics.append(pair)
  }
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = '×'
  btn.setAttribute('aria-label', '关闭字数统计')
  box.setAttribute('aria-label', '字数统计')
  const close = () => { back.remove(); dispose() }
  btn.onclick = close
  box.append(title, btn, p, metrics)
  back.appendChild(box)
  back.addEventListener('click', (e) => {
    if (e.target === back) close()
  })
  document.body.appendChild(back)
  const dispose = openModal(box, close, btn)
}

/** Ctrl+O：打开另一个文件（**新标签页**）。 */
export async function doOpen() {
  try {
    const path = await invoke<string | null>('pick_open_path')
    if (path) await openPath(path)
  } catch (e) {
    reportFailure(`无法打开文件：${String(e).replace(/^Error:\s*/, '')}`, { label: '重新选择', run: doOpen })
  }
}

/**
 * 打开一个文件并重建视图（换文档 = 新的块表 + 清掉旧的光标状态）。
 *
 * 有未保存的改动时**先存盘再打开**——不弹模态框（原生对话框容易被忽略），
 * 也不静默丢弃正在写的东西。存盘失败就不打开。
 */
export async function openPath(path: string) {
  // 始终开新标签：当前标签的未保存内容不受影响，不需要先保存/询问。
  await openDoc(path, true)
  updateWelcome(true)
}

/** 同一个路径打开失败（授权/权限/编码）时的统一提示，不吞错误。 */
export async function openManyPaths(paths: string[]): Promise<void> {
  for (const p of paths) {
    try {
      await openPath(p)
    } catch (e) {
      renderStats(`没打开 ${p.split(/[\\/]/).pop() || p}：${String(e).replace(/^Error:\s*/, '')}`)
    }
  }
}
