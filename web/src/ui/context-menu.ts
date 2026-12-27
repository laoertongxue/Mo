/** 右键菜单项。 */
export type ContextMenuItem =
  | { label: string; hint?: string; onPick: () => void }
  | { label: string; children: ContextMenuItem[] }
  | { sep: true }

/**
 * 右键上下文菜单（段落命令 + 常用操作）。
 *
 * 分组在原菜单内切换。菜单接管方向键，执行命令或关闭时恢复编辑焦点。
 */
export function createContextMenu(items: ContextMenuItem[]) {
  const el = document.createElement('div')
  el.id = 'ctx-menu'
  el.hidden = true
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', '上下文菜单')
  let returnFocus: HTMLElement | null = null

  let anchorX = 0
  let anchorY = 0
  let back: (() => void) | undefined

  function position(index = 0): void {
    el.scrollTop = 0
    el.style.left = '0px'
    el.style.top = '0px'
    el.style.left = Math.max(8, Math.min(anchorX, window.innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(anchorY, window.innerHeight - el.offsetHeight - 8)) + 'px'
    const row = el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index]
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }

  function fill(next: ContextMenuItem[], parent?: () => void, title = '上下文菜单'): void {
    back = parent
    el.setAttribute('aria-label', title)
    const page: ContextMenuItem[] = parent ? [{ label: '返回', hint: '←', onPick: parent }, ...next] : next
    let index = 0
    el.textContent = ''
    for (const it of page) {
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
      const group = 'children' in it
      const hintText = group ? '›' : it.hint
      if (hintText) {
        const hint = document.createElement('span')
        hint.className = 'ctx-hint'
        hint.textContent = hintText
        row.appendChild(hint)
      }
      const slot = index++
      if (group) {
        row.dataset.group = 'true'
        row.onclick = () => {
          fill(it.children, () => {
            fill(next, parent, title)
            position(slot)
          }, it.label)
          position(1)
        }
      } else if (parent && slot === 0) {
        row.onclick = parent
      } else {
        row.onclick = () => {
          hide()
          it.onPick()
        }
      }
      el.appendChild(row)
    }
  }
  el.addEventListener('mousedown', (e) => e.preventDefault())
  el.addEventListener('keydown', (e) => {
    const rows = [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    if (!rows.length) return
    const active = document.activeElement as HTMLButtonElement | null
    if (e.key === 'ArrowLeft' && back) {
      e.preventDefault()
      e.stopPropagation()
      back()
      return
    }
    if (e.key === 'ArrowRight' && active?.dataset.group && rows.includes(active)) {
      e.preventDefault()
      e.stopPropagation()
      active.click()
      return
    }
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
    rows[next]?.scrollIntoView({ block: 'nearest' })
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
  window.addEventListener('scroll', (event) => {
    if (!el.hidden && !(event.target instanceof Node && el.contains(event.target))) hide()
  }, true)

  return {
    el,
    setItems(next: ContextMenuItem[]) { items = next },
    /** 在屏幕坐标 (x, y) 处弹出（越界时往里收）。 */
    show(x: number, y: number): void {
      if (el.hidden) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      anchorX = x
      anchorY = y
      fill(items)
      el.hidden = false
      position()
    },
    hide,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
