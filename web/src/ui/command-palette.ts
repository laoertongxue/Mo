import { openModal } from './modal'

export type CommandItem = {
  id: string
  label: string
  hint?: string
  /** 路径仍用于搜索和悬停，行尾只显示具有区分度的目录。 */
  filePath?: string
  group: string
  run: () => void
}

/** 命令面板和快速跳转共用的搜索列表。 */
export function createCommandPalette(initialCommands: CommandItem[]) {
  let commands = initialCommands
  let extraMatches: ((query: string) => CommandItem[]) | undefined
  const el = document.createElement('div')
  el.id = 'command-palette'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', '命令面板')

  const box = document.createElement('div')
  box.className = 'command-box'
  const title = document.createElement('p')
  title.className = 'command-title'
  title.textContent = '命令面板'
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'command-input'
  input.placeholder = '搜索命令：设置、阅读、同步、历史…'
  input.spellcheck = false
  input.setAttribute('aria-label', '搜索命令')
  const list = document.createElement('div')
  list.id = 'command-options'
  list.tabIndex = -1
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-controls', list.id)
  input.setAttribute('aria-expanded', 'false')
  list.className = 'command-list'
  list.setAttribute('role', 'listbox')
  const foot = document.createElement('div')
  foot.className = 'command-foot'
  foot.textContent = '↑↓ 选择 · Enter 执行 · Esc 关闭'
  box.appendChild(title)
  box.appendChild(input)
  box.appendChild(list)
  box.appendChild(foot)
  el.appendChild(box)

  let filtered: CommandItem[] = []
  let visibleCount = 200
  list.addEventListener('scroll', () => {
    if (visibleCount >= filtered.length || list.scrollTop + list.clientHeight < list.scrollHeight - 50) return
    const top = list.scrollTop
    visibleCount += 200
    render(false)
    list.scrollTop = top
  })
  let active = 0
  let dispose: (() => void) | null = null

  function close(): void {
    if (el.hidden) return
    el.hidden = true
    input.setAttribute('aria-expanded', 'false')
    if (extraMatches) {
      extraMatches = undefined
      filtered = []
      commands = initialCommands
      list.replaceChildren()
    }
    input.removeAttribute('aria-activedescendant')
    const d = dispose
    dispose = null
    d?.()
  }

  function run(item: CommandItem): void {
    close()
    item.run()
  }

  function render(follow = true): void {
    input.removeAttribute('aria-activedescendant')
    list.textContent = ''
    if (filtered.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'command-empty'
      empty.setAttribute('role', 'status')
      empty.textContent = '没有匹配的结果'
      list.appendChild(empty)
      return
    }
    let lastGroup = ''
    filtered.slice(0, Math.max(visibleCount, active + 1)).forEach((item, i) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group
        const g = document.createElement('p')
        g.className = 'command-group'
        g.textContent = item.group
        list.appendChild(g)
      }
      const row = document.createElement('div')
      row.id = `command-option-${i}`
      row.setAttribute('aria-posinset', String(i + 1))
      row.setAttribute('aria-setsize', String(filtered.length))
      row.className = 'command-row'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', i === active ? 'true' : 'false')
      if (i === active) {
        row.classList.add('active')
        input.setAttribute('aria-activedescendant', row.id)
      }
      const label = document.createElement('span')
      label.textContent = item.label
      label.title = item.label
      row.appendChild(label)
      if (item.hint) {
        const hint = document.createElement('kbd')
        const folders = item.filePath?.split(/[\\/]/).filter(Boolean).slice(0, -1)
        hint.textContent = folders?.length ? folders.slice(-2).join(' / ') : item.hint
        hint.title = item.hint
        row.appendChild(hint)
      }
      row.onclick = () => run(item)
      list.appendChild(row)
    })
    if (follow) list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }

  function move(delta: number): void {
    const next = Math.max(0, Math.min(filtered.length - 1, active + delta))
    if (next === active) return
    active = next
    const row = list.querySelector(`#command-option-${active}`)
    if (!row) {
      render()
      return
    }
    const previous = list.querySelector('.active')
    previous?.classList.remove('active')
    previous?.setAttribute('aria-selected', 'false')
    row.classList.add('active')
    row.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  }

  function filter(keepId?: string): void {
    const q = input.value.trim().toLowerCase()
    visibleCount = 200
    filtered = commands.filter((c) => {
      if (!q) return true
      return `${c.group} ${c.label} ${c.hint ?? ''}`.toLowerCase().includes(q)
    })
    if (q && extraMatches) filtered = filtered.concat(extraMatches(q))
    // 大纲异步追加时保留用户已选的命令，继续输入时从首项开始。
    active = keepId === undefined ? 0 : Math.max(0, filtered.findIndex((item) => item.id === keepId))
    render()
  }

  input.addEventListener('input', () => filter())
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault()
      const visible = Math.max(1, Math.floor(list.clientHeight / (list.querySelector('.command-row')?.clientHeight || 36)) - 1)
      move(e.key === 'PageDown' ? visible : -visible)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = filtered[active]
      if (item) run(item)
    }
  })
  el.addEventListener('mousedown', (e) => {
    // 点击分组、列表空白或选项时，保留输入框的键盘导航。
    if (e.target !== input) e.preventDefault()
    if (e.target === el) close()
  })

  return {
    el,
    setCommands(next: CommandItem[], extra?: (query: string) => CommandItem[]): void {
      extraMatches = extra
      commands = next
      if (!el.hidden) filter(filtered[active]?.id)
    },
    open(heading?: string, placeholder = '搜索命令：设置、阅读、同步、历史…'): void {
      if (heading) title.textContent = heading
      el.setAttribute('aria-label', heading || '命令面板')
      list.setAttribute('aria-label', heading || '命令')
      input.setAttribute('aria-expanded', 'true')
      input.placeholder = placeholder
      input.setAttribute('aria-label', heading || '搜索命令')
      if (!el.hidden) {
        input.focus()
        return
      }
      el.hidden = false
      input.value = ''
      filter()
      dispose = openModal(el, close, input)
    },
    close,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
