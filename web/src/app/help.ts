import { proxy } from '../editor/instance'
import type { CommandItem } from '../ui'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { srcMode } from './dom'
import { dragPlain } from '../editor/selection'
import { renderStats } from './status'

export let revealPhrase = '在访达中显示'

export function applyRevealPhrase(os: string, baseCommands: CommandItem[]): void {
  revealPhrase = os === 'windows' ? '在资源管理器中显示' : os === 'linux' ? '在文件管理器中显示' : '在访达中显示'
  document.querySelectorAll<HTMLButtonElement>('button[data-cmd="reveal-in-finder"]').forEach((b) => {
    b.textContent = revealPhrase
  })
  const item = baseCommands.find((c) => c.id === 'reveal-in-finder')
  if (item) item.label = revealPhrase
}

function showNote(title: string, body: HTMLElement): void {
  const back = document.createElement('div')
  back.className = 'modal-back'
  const box = document.createElement('div')
  box.className = 'modal-box'
  const h = document.createElement('p')
  h.textContent = title
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  close.onclick = () => back.remove()
  box.append(h, body, close)
  back.appendChild(box)
  back.addEventListener('click', (e) => {
    if (e.target === back) back.remove()
  })
  document.body.appendChild(back)
}

export async function showAbout(): Promise<void> {
  let ver = ''
  try {
    ver = await invoke<string>('app_version')
  } catch {
    ver = ''
  }
  const body = document.createElement('div')
  const p = document.createElement('p')
  p.textContent = `墨 ${ver} 是免费的所见即所得 Markdown 编辑器。文件仍是 Markdown。长文只排版屏幕上的块。可以导出 HTML、PDF、Word 和 PNG。发行签名情况请查看对应版本的发布说明。`
  const a = document.createElement('button')
  a.type = 'button'
  a.textContent = '打开 Releases'
  a.onclick = () => void openUrl('https://github.com/laoertongxue/Mo/releases')
  body.append(p, a)
  showNote('关于墨', body)
}

export function showShortcuts(baseCommands: CommandItem[]): void {
  const body = document.createElement('div')
  // 快捷键表与命令面板/原生菜单同源（baseCommands 的 id/label/hint），不再手写 8 条。
  const seen = new Set<string>()
  for (const c of baseCommands) {
    if (!c.hint) continue
    const key = `${c.label}|${c.hint}`
    if (seen.has(key)) continue
    seen.add(key)
    const p = document.createElement('p')
    p.textContent = `${c.label}  ${c.hint}`
    body.appendChild(p)
  }
  showNote('快捷键', body)
}

export async function lookUpSelection(): Promise<void> {
  let text = ''
  if (document.activeElement === srcMode) {
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    text = srcMode.value.slice(Math.min(a, b), Math.max(a, b))
  } else {
    const a = proxy.ta.selectionStart ?? 0
    const b = proxy.ta.selectionEnd ?? a
    text = proxy.ta.value.slice(Math.min(a, b), Math.max(a, b))
    if (!text.trim() && dragPlain.trim()) text = dragPlain
  }
  const phrase = text.trim()
  if (!phrase) {
    renderStats('先选中要查询的文字')
    return
  }
  try {
    await invoke('lookup_text', { text: phrase })
  } catch (e) {
    renderStats(String(e).replace(/^Error:\s*/, ''))
  }
}
