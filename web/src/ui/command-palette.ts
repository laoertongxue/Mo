import { openModal } from './modal'

export type CommandItem = {
  id: string
  label: string
  hint?: string
  group: string
  run: () => void
}

/** 可搜索命令面板：Ctrl/Cmd+K。 */
export function createCommandPalette(initialCommands: CommandItem[]) {
  let commands = initialCommands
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
    const d = dispose
    dispose = null
    d?.()
  }

  function run(item: CommandItem): void {
    close()
    item.run()
  }

  function render(follow = true): void {
    list.textContent = ''
    if (filtered.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'command-empty'
      empty.textContent = '没有匹配的命令'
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
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'command-row'
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', i === active ? 'true' : 'false')
      if (i === active) row.classList.add('active')
      const label = document.createElement('span')
      label.textContent = item.label
      row.appendChild(label)
      if (item.hint) {
        const hint = document.createElement('kbd')
        hint.textContent = item.hint
        row.appendChild(hint)
      }
      row.onclick = () => run(item)
      list.appendChild(row)
    })
    if (!follow) return
    const selected = list.querySelectorAll('.command-row')[active] as HTMLElement | undefined
    selected?.scrollIntoView({ block: 'nearest' })
  }

  function filter(): void {
    const q = input.value.trim().toLowerCase()
    visibleCount = 200
    filtered = commands.filter((c) => {
      if (!q) return true
      return `${c.group} ${c.label} ${c.hint ?? ''}`.toLowerCase().includes(q)
    })
    active = 0
    render()
  }

  input.addEventListener('input', filter)
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      active = Math.min(filtered.length - 1, active + 1)
      render()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      active = Math.max(0, active - 1)
      render()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = filtered[active]
      if (item) run(item)
    }
  })
  el.addEventListener('mousedown', (e) => {
    if (e.target === el) close()
  })

  return {
    el,
    setCommands(next: CommandItem[]): void {
      commands = next
      if (!el.hidden) filter()
    },
    open(heading?: string, placeholder = '搜索命令：设置、阅读、同步、历史…'): void {
      if (heading) title.textContent = heading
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
