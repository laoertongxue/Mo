import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import { pickNotesRoot, openDoc, jumpToDocLine } from './actions'

let vaultGen = 0

export function cancelVaultSearch() {
  ++vaultGen
  document.getElementById('vault-hits')?.replaceChildren()
  document.getElementById('vault-status')?.replaceChildren()
}

export async function searchVault(query: string): Promise<void> {
  const gen = ++vaultGen
  const root = configState.settings.notes_root
  const q = query.trim()
  const scope = `整个笔记库正文「${q}」`
  const host = document.getElementById('vault-hits')
  const status = document.getElementById('vault-status')
  const setStatus = (text: string, withPicker = false): void => {
    if (!status) return
    status.replaceChildren()
    status.textContent = q ? `${scope} · ${text}` : text
    if (withPicker) {
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'panel-btn'
      pick.textContent = '选择笔记库文件夹'
      pick.onclick = () => void pickNotesRoot()
      status.appendChild(pick)
    }
  }
  host?.replaceChildren()
  if (!q) {
    setStatus('先输入要查找的文字。')
    return
  }
  if (!configState.settings.notes_root) {
    setStatus('还没有笔记库。选择一个文件夹后，才能在笔记库中查找。', true)
    return
  }
  setStatus('正在查找…')
  try {
    const hits = await invoke<{ path: string; line: number; preview: string }[]>('search_notes', {
      expectedRoot: root,
      query: q,
      limit: 80,
    })
    if (gen !== vaultGen || root !== configState.settings.notes_root || !host) return
    host.replaceChildren()
    if (!hits.length) {
      setStatus('笔记库里没有找到匹配的正文。')
      return
    }
    setStatus(`找到 ${hits.length} 处`)
    for (const hit of hits) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'panel-btn'
      b.textContent = `${hit.path.split(/[\\/]/).pop() || hit.path} · ${hit.preview}`
      b.onclick = () => {
        vaultGen++
        void openDoc(hit.path, true).then(() => {
          if (hit.line > 0) void jumpToDocLine(hit.line)
        })
      }
      host.appendChild(b)
    }
  } catch (e) {
    if (gen !== vaultGen || root !== configState.settings.notes_root) return
    setStatus(`查找失败：${String(e).replace(/^Error:\s*/, '')}`)
  }
}
