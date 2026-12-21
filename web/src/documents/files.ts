import { docState, cur } from './session'
import { renderStats, reportFailure, docChars, updateDocInfo } from '../app/status'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { revealPhrase } from '../app/help'
import { askText } from '../ui'
import { invoke } from '@tauri-apps/api/core'
import { readingViews, rememberReading } from '../settings/reading'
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

export async function renameCurrentDoc(): Promise<void> {
  const t = cur()
  if (!t?.path) {
    renderStats('请先保存文档再重命名')
    return
  }
  const current = t.path.split(/[\\/]/).pop() || '未命名.md'
  const next = await askText('新文件名', current, '重命名')
  if (next == null) return
  const name = next.trim()
  if (!name || name === current) return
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
    // 草稿键按路径 FNV：改名后旧键的草稿删掉（新路径由 Rust 迁移历史/标签/同步状态）。
    if (oldPath && oldPath !== p) void invoke('delete_draft', { key: draftKeyForPath(oldPath) }).catch(() => undefined)
    updateTitle()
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
  const name = docState.docPath ? docState.docPath.split(/[\\/]/).pop()! : '未命名'
  const line = `${name} · ${chars.toLocaleString('zh-CN')} 字 · ${blocks} 块`
  renderStats(line)
  updateDocInfo()
  document.getElementById('wordcount-pop')?.remove()
  const back = document.createElement('div')
  back.id = 'wordcount-pop'
  back.className = 'modal-back'
  const box = document.createElement('div')
  box.className = 'modal-box'
  const p = document.createElement('p')
  p.textContent = line
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = '关闭'
  btn.onclick = () => back.remove()
  box.append(p, btn)
  back.appendChild(box)
  back.addEventListener('click', (e) => {
    if (e.target === back) back.remove()
  })
  document.body.appendChild(back)
}

/** Ctrl+O：打开另一个文件（**新标签页**）。 */
export async function doOpen() {
  const path = await invoke<string | null>('pick_open_path')
  if (!path) return
  await openDoc(path, true)
  updateWelcome(true)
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
