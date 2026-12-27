import { shortcutLabel } from './shortcuts.ts'
import type { CommandItem } from './ui/command-palette'

export type CommandPrefs = { pinned: string[]; recent: string[]; keys: Record<string, string> }
export const commandStorage = 'mo-command-prefs-v1'
const blocked = new Set(['trash-file', 'sync', 'sync-root', 'default', 'check-update', 'close-tab'])
export const canPromote = (id: string) => !blocked.has(id)

// 只接受独立的附加键位，系统及原生菜单的加速键保持有效。
export function availableChords(items: CommandItem[]): string[] {
  const taken = new Set(items.map(c => c.hint))
  const choices: string[] = []
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    // 正文和源码还用 Shift+Y 重做，部分文档命令及正文历史处理不区分 Alt。
    if (!'QWZYSOMPTCHX'.includes(letter)) choices.push('CmdOrCtrl+Shift+' + letter)
    if (!'QWZYSOM'.includes(letter)) choices.push('CmdOrCtrl+Alt+Shift+' + letter)
  }
  return choices.filter(key => !taken.has(shortcutLabel(key)))
}

export function readCommands(items: CommandItem[]): CommandPrefs {
  const out: CommandPrefs = { pinned: [], recent: [], keys: {} }
  try {
    const raw = JSON.parse(localStorage.getItem(commandStorage) ?? '{}')
    const allowed = new Set(items.map(c => c.id).filter(canPromote))
    const keys = new Set(availableChords(items))
    for (const id of allowed) {
      const key = raw.keys?.[id]
      if (keys.delete(key)) out.keys[id] = key
    }
    for (const field of ['pinned', 'recent'] as const) {
      if (Array.isArray(raw[field])) {
        for (const id of raw[field]) {
          if (allowed.has(id) && !out[field].includes(id)) out[field].push(id)
          if (out[field].length === 5) break
        }
      }
    }
  } catch { /* 无法访问本地配置时沿用默认命令 */ }
  return out
}

export function storeCommands(prefs: CommandPrefs): boolean {
  try {
    localStorage.setItem(commandStorage, JSON.stringify(prefs))
    return true
  } catch { return false }
}

export function recordCommand(items: CommandItem[], id: string) {
  if (!canPromote(id) || !items.some(c => c.id === id)) return
  const prefs = readCommands(items)
  prefs.recent = [id, ...prefs.recent.filter(x => x !== id)].slice(0, 5)
  storeCommands(prefs)
}

export function orderedCommands(items: CommandItem[]): CommandItem[] {
  const { pinned, recent, keys } = readCommands(items)
  const remaining = new Map(items.map(c => [c.id, c]))
  const out: CommandItem[] = []
  for (const id of [...pinned, ...recent]) {
    const item = remaining.get(id)
    if (!item) continue
    out.push({ ...item, group: pinned.includes(id) ? '常用' : '最近使用' })
    remaining.delete(id)
  }
  return [...out, ...remaining.values()].map(c => ({
    ...c,
    hint: keys[c.id] ? shortcutLabel(keys[c.id]!) : c.hint,
    run: () => {
      recordCommand(items, c.id)
      c.run()
    },
  }))
}
