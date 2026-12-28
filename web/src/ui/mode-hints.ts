import { isMac, shortcutLabel } from '../shortcuts'

const descriptions = {
  focus: ['突出当前段落，淡化其他文字', 'F8'],
  typewriter: ['让光标行保持在视口中部', 'F9'],
  zen: ['隐藏工具栏和侧栏，沉浸写作', 'CmdOrCtrl+Shift+Enter'],
} as const

type Mode = keyof typeof descriptions
let active: HTMLButtonElement | null = null
let timer = 0
let tip: HTMLElement | undefined

export function hideModeHint() {
  clearTimeout(timer)
  tip?.remove()
  active = null
}

/** 状态栏和设置共用说明。提示不占据按钮宽度，也不会被状态栏的 overflow 裁掉。 */
export function bindModeHint(button: HTMLButtonElement, mode: Mode) {
  const [text, chord] = descriptions[mode]
  const shortcut = shortcutLabel(chord)
  button.setAttribute('aria-description', text + '，' + shortcut)
  button.setAttribute('aria-keyshortcuts', chord.replace('CmdOrCtrl', isMac() ? 'Meta' : 'Control'))
  function show() {
    if (active !== button || !button.isConnected || !button.offsetWidth || button.closest('[inert]')) return
    if (!tip) {
      tip = document.createElement('div')
      tip.className = 'mode-tip'
      tip.setAttribute('role', 'tooltip')
    }
    const key = document.createElement('kbd')
    key.textContent = shortcut
    tip.replaceChildren(text, key)
    document.body.append(tip)
    const rect = button.getBoundingClientRect()
    const left = Math.max(10, Math.min(innerWidth - tip.offsetWidth - 10, rect.right - tip.offsetWidth))
    tip.style.left = left + 'px'
    tip.style.top = (rect.top > tip.offsetHeight + 12 ? rect.top - tip.offsetHeight - 8 : rect.bottom + 8) + 'px'
  }
  const dismiss = () => { if (active === button) hideModeHint() }
  button.addEventListener('pointerenter', e => {
    if (e.pointerType === 'touch') return
    hideModeHint()
    active = button
    timer = window.setTimeout(show, 320)
  })
  button.addEventListener('focus', () => {
    if (!button.matches(':focus-visible')) return
    hideModeHint()
    active = button
    show()
  })
  button.addEventListener('pointerleave', dismiss)
  button.addEventListener('blur', dismiss)
  button.addEventListener('click', dismiss)
}

export function wireModeHints() {
  window.addEventListener('blur', hideModeHint)
  window.addEventListener('resize', hideModeHint)
  document.addEventListener('scroll', () => { if (active) hideModeHint() }, true)
  document.addEventListener('keydown', e => {
    if (!active || e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && tip?.isConnected) {
      e.preventDefault()
      e.stopPropagation()
    }
    hideModeHint()
  }, true)
}
