/**
 * 快捷键的平台写法。原生菜单仍用 CmdOrCtrl，由系统画；
 * 右键、更多菜单、欢迎页、命令面板读这里。
 */

const MAC =
  typeof navigator !== 'undefined' &&
  (/Mac|iPhone|iPad/.test(navigator.platform) || navigator.userAgent.includes('Mac'))

export function isMac(): boolean {
  return MAC
}

// 与原生 build_menu 一致。切换时整组替换，避免同一按键触发两个命令。
const moKeys = {
  outline: 'CmdOrCtrl+Shift+O',
  navigate: 'CmdOrCtrl+J',
  'quick-open': '',
  'scroll-selection': '',
}
const typoraKeys = {
  outline: 'CmdOrCtrl+Alt+O',
  navigate: 'CmdOrCtrl+Alt+J',
  'quick-open': moKeys.outline,
  'scroll-selection': moKeys.navigate,
}
export let navigationKeys = moKeys

export function setNavigationKeys(typora: boolean) {
  navigationKeys = typora ? typoraKeys : moKeys
}

export function navigationCommand(e: KeyboardEvent): keyof typeof moKeys | 'reopen-tab' | undefined {
  if (e.metaKey === e.ctrlKey || e.getModifierState('AltGraph')) return
  // macOS 按住 Option 时 key 可能是 ø 或 ∆。
  const key = e.altKey && e.code ? e.code.slice(3) : e.key.toUpperCase()
  if (key === 'T' && e.shiftKey && !e.altKey) return 'reopen-tab'
  if (key !== 'O' && key !== 'J') return
  const accel = 'CmdOrCtrl+' + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + key
  for (const id of Object.keys(navigationKeys) as (keyof typeof moKeys)[]) {
    if (navigationKeys[id] === accel) return id
  }
}

/** `CmdOrCtrl+Shift+S` → macOS `⌘⇧S`，其他系统 `Ctrl+Shift+S`。 */
export function shortcutLabel(accel: string): string {
  if (!accel) return ''
  if (!MAC) {
    return accel.replace(/CmdOrCtrl/g, 'Ctrl')
  }
  return accel
    .replace(/CmdOrCtrl/g, '⌘')
    .replace(/Alt/g, '⌥')
    .replace(/Shift/g, '⇧')
    .replace(/Enter/g, '↩')
    .replace(/\+/g, '')
}

/** 欢迎页、更多菜单、顶栏按钮上的快捷键，按当前系统写成 ⌘ 或 Ctrl。 */
export function paintShortcutChrome(): void {
  document.querySelectorAll<HTMLElement>('[data-accel]').forEach((el) => {
    if (el.id === 'icon-outline') el.dataset.accel = navigationKeys.outline
    if (el.parentElement?.dataset.cmd === 'navigate') el.dataset.accel = navigationKeys.navigate
    const accel = el.dataset.accel
    if (!accel) return
    const label = shortcutLabel(accel)
    if (el.tagName === 'KBD') el.textContent = label
    else if (el.hasAttribute('title')) {
      const name = el.getAttribute('aria-label') || ''
      el.title = name ? `${name} (${label})` : label
    }
  })
}
