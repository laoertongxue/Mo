/** 标签页的展示信息。 */
export type TabInfo = {
  id: string
  /** 文件名（未命名的新文档用"未命名"）。 */
  title: string
  dirty: boolean
}

/** 渲染标签栏。 */
export function renderTabs(
  host: HTMLElement,
  tabs: TabInfo[],
  curId: string,
  onSelect: (id: string) => void,
  onClose: (id: string) => void,
): void {
  const hadFocus = host.contains(document.activeElement)
  host.textContent = ''
  tabs.forEach((t, idx) => {
    const el = document.createElement('div')
    el.className = 'tab' + (t.id === curId ? ' cur' : '')
    el.dataset.tab = t.id
    el.title = t.title + (t.dirty ? ' · 有未保存的修改' : '')

    const main = document.createElement('button')
    main.type = 'button'
    main.className = 'tab-main'
    main.setAttribute('role', 'tab')
    main.setAttribute('aria-selected', t.id === curId ? 'true' : 'false')
    main.tabIndex = t.id === curId ? 0 : -1
    const name = document.createElement('span')
    name.className = 'tab-name'
    name.textContent = t.title
    main.appendChild(name)
    if (t.dirty) {
      const dot = document.createElement('span')
      dot.className = 'tab-dot'
      dot.title = '有未保存的修改'
      dot.setAttribute('aria-hidden', 'true')
      main.appendChild(dot)
    }
    main.onclick = () => onSelect(t.id)
    main.onkeydown = (e) => {
      const n = tabs.length
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        if (!n) return
        let next = idx
        if (e.key === 'ArrowRight') next = (idx + 1) % n
        else if (e.key === 'ArrowLeft') next = (idx - 1 + n) % n
        else if (e.key === 'Home') next = 0
        else next = n - 1
        onSelect(tabs[next]!.id)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onSelect(t.id)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        onClose(t.id)
      }
    }

    const x = document.createElement('button')
    x.type = 'button'
    x.className = 'tab-x'
    x.textContent = '×'
    x.title = '关闭'
    x.tabIndex = -1
    x.setAttribute('aria-label', `关闭 ${t.title}`)
    x.onclick = (e) => {
      e.stopPropagation()
      onClose(t.id)
    }
    el.appendChild(main)
    el.appendChild(x)
    host.appendChild(el)
  })
  // 标签会横向溢出且滚动条被隐藏：重绘后把当前标签滚进可视区，键盘切换才看得见。
  const curTab = host.querySelector<HTMLElement>('.tab.cur') ?? host.querySelector<HTMLElement>('.tab')
  curTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  // 键盘/点击切换后标签 DOM 会重绘：把焦点交还当前标签，避免掉回 body。
  if (hadFocus) {
    curTab?.querySelector<HTMLElement>('.tab-main')?.focus({ preventScroll: true })
  }
}
