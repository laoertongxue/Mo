import { titleError, titleStem } from '../document-title'

/** 标签页的展示信息。 */
export type TabInfo = {
  id: string
  /** 文件名（未命名的新文档用"未命名"）。 */
  title: string
  dirty: boolean
  untitled?: boolean
}

/** 未落盘的名称可随点入正文确认。已有文件必须明确按回车才会改名。 */
export function editTabTitle(tab: HTMLElement, name: string, untitled: boolean, focusBody: () => void) {
  return new Promise<string | null>((resolve) => {
    const field = document.createElement('input')
    field.className = 'tab-title-input'
    field.value = name
    field.placeholder = '未命名'
    field.spellcheck = false
    field.setAttribute('aria-label', untitled ? '文稿标题' : '重命名文件')
    field.title = '回车确认并返回正文，Esc 取消'
    const finish = (value: string | null, restoreFocus: boolean) => {
      field.onblur = null
      field.remove()
      if (restoreFocus) focusBody()
      resolve(value)
    }
    field.oninput = () => field.setCustomValidity('')
    field.onblur = () => {
      const value = field.value.trim()
      finish(untitled && !titleError(value) ? value : null, false)
    }
    field.onkeydown = (e) => {
      e.stopPropagation()
      if (e.isComposing || e.keyCode === 229 || (e.key !== 'Enter' && e.key !== 'Escape')) return
      e.preventDefault()
      if (e.key === 'Escape') return finish(null, true)
      const value = field.value.trim()
      field.setCustomValidity(titleError(value))
      if (field.reportValidity()) finish(value, true)
    }
    tab.prepend(field)
    tab.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    field.focus({ preventScroll: true })
    field.setSelectionRange(0, titleStem(name).length)
  })
}

/** 缩窗、展开书架或切换视图会改变标签栏宽度，但不会重新渲染标签。 */
export function observeTabStrip(host: HTMLElement): ResizeObserver {
  const observer = new ResizeObserver(() => {
    if (!host.clientWidth || host.scrollWidth <= host.clientWidth) return
    host.querySelector('.tab.cur')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  })
  observer.observe(host)
  return observer
}

/** 渲染标签栏。 */
export function renderTabs(
  host: HTMLElement,
  tabs: TabInfo[],
  curId: string,
  onSelect: (id: string) => void,
  onClose: (id: string) => void,
  onRename?: (id: string, inline?: boolean) => void,
): void {
  const hadFocus = host.contains(document.activeElement)
  const existing = new Map([...host.querySelectorAll<HTMLElement>('.tab')].map(el => [el.dataset.tab, el]))
  const previousId = host.querySelector<HTMLElement>('.tab.cur')?.dataset.tab
  tabs.forEach((t, idx) => {
    const el = existing.get(t.id) ?? document.createElement('div')
    existing.delete(t.id)
    el.className = 'tab' + (t.id === curId ? ' cur' : '')
    el.dataset.tab = t.id
    el.title = t.title + (t.dirty ? ' · 有未保存的修改' : '')

    const main = el.querySelector<HTMLButtonElement>('.tab-main') ?? document.createElement('button')
    main.type = 'button'
    main.className = 'tab-main'
    main.setAttribute('role', 'tab')
    main.setAttribute('aria-selected', t.id === curId ? 'true' : 'false')
    main.tabIndex = t.id === curId ? 0 : -1
    main.setAttribute('aria-label', el.title)
    const name = main.querySelector<HTMLElement>('.tab-name') ?? document.createElement('span')
    name.className = 'tab-name'
    if (name.textContent !== t.title) name.textContent = t.title
    if (!name.parentElement) main.appendChild(name)
    const existingDot = main.querySelector('.tab-dot')
    if (!t.dirty) existingDot?.remove()
    if (t.dirty && !existingDot) {
      const dot = document.createElement('span')
      dot.className = 'tab-dot'
      dot.title = '有未保存的修改'
      dot.setAttribute('aria-hidden', 'true')
      main.appendChild(dot)
    }
    const canName = t.id === curId && t.untitled
    main.onclick = () => canName && onRename ? onRename(t.id, true) : onSelect(t.id)
    if (onRename) {
      main.title = canName ? '点击编辑标题，回车进入正文' : '双击重命名'
      main.ondblclick = () => onRename(t.id)
    }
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
      } else if (e.key === 'F2' && onRename && t.id === curId) {
        e.preventDefault()
        onRename(t.id, true)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onSelect(t.id)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        onClose(t.id)
      }
    }

    const x = el.querySelector<HTMLButtonElement>('.tab-x') ?? document.createElement('button')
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
    if (!main.parentElement) el.append(main, x)
    const edit = el.querySelector<HTMLButtonElement>('.tab-rename')
    if (onRename && t.id === curId) {
      const button = edit ?? document.createElement('button')
      button.type = 'button'
      button.className = 'tab-rename'
      button.title = t.untitled ? '编辑标题，回车进入正文' : '重命名文件'
      button.setAttribute('aria-label', button.title)
      main.setAttribute('aria-keyshortcuts', 'F2')
      button.onclick = () => onRename(t.id, true)
      if (!edit) el.insertBefore(button, x)
    } else {
      main.removeAttribute('aria-keyshortcuts')
      edit?.remove()
    }
    if (host.children[idx] !== el) host.insertBefore(el, host.children[idx] ?? null)
  })
  for (const el of existing.values()) el.remove()
  // 标签会横向溢出且滚动条被隐藏：重绘后把当前标签滚进可视区，键盘切换才看得见。
  const curTab = host.querySelector<HTMLElement>('.tab.cur') ?? host.querySelector<HTMLElement>('.tab')
  curTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  // 键盘/点击切换后标签 DOM 会重绘：把焦点交还当前标签，避免掉回 body。
  if (hadFocus && (previousId !== curId || !host.contains(document.activeElement))) {
    curTab?.querySelector<HTMLElement>('.tab-main')?.focus({ preventScroll: true })
  }
}
