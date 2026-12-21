/** 右键菜单项。 */
export type ContextMenuItem = { label: string; hint?: string; onPick: () => void } | { sep: true }

/**
 * 右键上下文菜单（段落命令 + 常用操作）。
 *
 * 按下菜单项时**不能**让焦点离开代理 textarea —— 焦点一丢，
 * 键盘输入就打到 body 上去了（用户会以为编辑器坏了）。
 * 所以这里在 mousedown 上 preventDefault。
 */
export function createContextMenu(items: ContextMenuItem[]) {
  const el = document.createElement('div')
  el.id = 'ctx-menu'
  el.hidden = true
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', '上下文菜单')
  let returnFocus: HTMLElement | null = null

  function fill(next: ContextMenuItem[]): void {
    el.textContent = ''
    for (const it of next) {
      if ('sep' in it) {
        const s = document.createElement('div')
        s.className = 'ctx-sep'
        s.setAttribute('role', 'separator')
        el.appendChild(s)
        continue
      }
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'ctx-item'
      row.setAttribute('role', 'menuitem')
      const label = document.createElement('span')
      label.textContent = it.label
      row.appendChild(label)
      if (it.hint) {
        const hint = document.createElement('span')
        hint.className = 'ctx-hint'
        hint.textContent = it.hint
        row.appendChild(hint)
      }
      row.onclick = () => {
        hide()
        it.onPick()
      }
      el.appendChild(row)
    }
  }
  fill(items)
  el.addEventListener('mousedown', (e) => e.preventDefault())
  el.addEventListener('keydown', (e) => {
    const rows = [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    if (!rows.length) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hide()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const cur = rows.indexOf(document.activeElement as HTMLButtonElement)
    let next = cur < 0 ? 0 : cur
    if (e.key === 'ArrowDown') next = (cur + 1 + rows.length) % rows.length
    else if (e.key === 'ArrowUp') next = (cur - 1 + rows.length) % rows.length
    else if (e.key === 'Home') next = 0
    else next = rows.length - 1
    rows[next]?.focus({ preventScroll: true })
  })

  function hide(): void {
    if (el.hidden) return
    el.hidden = true
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }

  // 点外面 / 按 Esc / 滚动 → 关掉
  document.addEventListener('mousedown', (e) => {
    if (!el.hidden && !el.contains(e.target as Node)) hide()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide()
  })
  window.addEventListener('scroll', hide, true)

  return {
    el,
    setItems: fill,
    /** 在屏幕坐标 (x, y) 处弹出（越界时往里收）。 */
    show(x: number, y: number): void {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      el.hidden = false
      el.style.left = '0px'
      el.style.top = '0px'
      const w = el.offsetWidth
      const h = el.offsetHeight
      el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`
      el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`
      el.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    },
    hide,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
