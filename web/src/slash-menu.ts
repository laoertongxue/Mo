/**
 * 斜杠菜单：行首输入 `/` 后弹出，复用段落和图表命令表。
 */

import { BLOCK_COMMANDS, type BlockCommand, type BlockCommandItem } from './paragraph.ts'
import { diagrams } from './writing.ts'
import { shortcutLabel } from './shortcuts.ts'

export type SlashCommand = BlockCommand | typeof diagrams[number]['cmd'] | 'image' | 'link' | 'toc'
type SlashItem = Omit<BlockCommandItem, 'cmd'> & { cmd: SlashCommand; group: '基础' | '插入' | '图表' }

// 只在斜杠菜单里调整顺序。未指定优先级的命令仍按原表顺序列出。
const insert: SlashCommand[] = ['table', 'image', 'link', 'code', 'math', 'toc', 'hr', 'callout']
const priority: SlashCommand[] = ['h1', 'h2', 'h3', 'ul', 'ol', 'task', 'quote', 'p', ...insert,
  'mermaid-mindmap', 'mermaid-flow']
const rank = (cmd: SlashCommand) => {
  const i = priority.indexOf(cmd)
  return i < 0 ? priority.length : i
}
const items: SlashItem[] = [
  ...BLOCK_COMMANDS.map((item): SlashItem => ({ ...item, group: insert.includes(item.cmd) ? '插入' : '基础' })),
  { cmd: 'image', label: '图片', group: '插入' },
  { cmd: 'link', label: '链接', group: '插入' },
  { cmd: 'toc', label: '目录', group: '插入' },
  ...diagrams.map((item): SlashItem => ({ ...item, group: '图表' })),
]
const groups = ['基础', '插入', '图表']
items.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || rank(a.cmd) - rank(b.cmd))

const aliases: Partial<Record<SlashCommand, string>> = {
  ul: 'bullet list 项目符号', ol: 'numbered list 编号', task: 'todo checklist 待办 清单',
  p: 'paragraph 段落', math: 'latex 数学', callout: '提示 高亮块',
  image: '图片 插图 照片', link: '网址 网页', toc: '目录 大纲',
  hr: 'divider 分隔线 水平线', 'mermaid-mindmap': '脑图', 'mermaid-sequence': '序列图',
}

export type SlashMatch = {
  /** `/` 在源码中的起点（与 caret 同一坐标系）。 */
  start: number
  /** `/` 之后、光标之前的过滤串。 */
  query: string
}

/** 光标前是否构成斜杠触发（同行、无空白查询）。 */
export function detectSlash(src: string, caret: number): SlashMatch | null {
  if (caret < 1 || caret > src.length) return null
  let i = caret - 1
  while (i >= 0 && src[i] !== '\n' && src[i] !== '/') i--
  if (i < 0 || src[i] !== '/') return null
  // 只在行首。空白后面的 / 会撞上路径和英文，不弹出。
  if (i > 0 && src[i - 1] !== '\n') return null
  const query = src.slice(i + 1, caret)
  if (!query) return { start: i, query: '' }
  if (/[\s\n]/.test(query)) return null
  return { start: i, query }
}

export function filterSlashItems(query: string): SlashItem[] {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return items
  // /er 精确指向实体关系图，不能被每条 Mermaid 共有的前缀命中。
  const diagram = items.find(c => c.cmd === 'mermaid-' + q)
  if (diagram) return [diagram]
  return items.filter(c => c.cmd.includes(q) || c.group === q ||
    c.label.toLowerCase().replace(/\s+/g, '').includes(q) ||
    aliases[c.cmd]?.includes(q) || (c.accel && shortcutLabel(c.accel).toLowerCase().includes(q)))
}

type Anchor = { left: number; top: number; height: number }

/** 向下优先。两侧都放不下时，限制到较宽裕的一侧，不能盖住插入点。 */
export function slashLayout(anchor: Anchor, width: number, height: number, viewportW: number, viewportH: number) {
  const pad = 8, gap = 6
  const left = Math.max(pad, Math.min(anchor.left, viewportW - width - pad))
  const bottom = anchor.top + anchor.height + gap
  const below = viewportH - pad - bottom
  const above = anchor.top - gap - pad
  const preferred = Math.min(height, 360, viewportH / 2)
  const flip = below < preferred && above > below
  const maxHeight = Math.max(0, Math.min(preferred, flip ? above : below))
  const top = flip ? anchor.top - gap - maxHeight : bottom
  return { left, top: Math.max(pad, Math.min(top, viewportH - pad - maxHeight)), maxHeight }
}

export type SlashMenu = {
  el: HTMLElement
  open: boolean
  index: number
  match: SlashMatch | null
  items: SlashItem[]
  show: (anchor: Anchor, match: SlashMatch, items: SlashItem[]) => void
  hide: () => void
  move: (delta: number) => void
  current: () => SlashItem | null
}

export function createSlashMenu(
  onPick: (cmd: SlashCommand, match: SlashMatch) => void,
  watchAnchor?: (place: (anchor: Anchor) => void) => () => void,
): SlashMenu {
  const el = document.createElement('div')
  el.id = 'slash-menu'
  el.className = 'slash-menu'
  el.hidden = true
  el.setAttribute('role', 'listbox')
  el.setAttribute('aria-label', '插入块')
  el.setAttribute('aria-description', '上下键选择，回车或 Tab 插入，Esc 关闭')
  document.body.appendChild(el)
  let stopWatching: (() => void) | undefined
  const buttons: HTMLButtonElement[] = []

  const state: SlashMenu = {
    el,
    open: false,
    index: 0,
    match: null,
    items: [],
    show(anchor, match, items) {
      if (!items.length) return state.hide()
      // 同一笔输入的回包和 selectionchange 只修正几何，不覆盖已按下的方向键。
      if (state.match?.start === match.start && state.match.query === match.query) {
        place(anchor)
        return
      }
      if (!state.open) stopWatching = watchAnchor?.(place)
      state.match = match
      state.items = items
      state.index = 0
      state.open = true
      el.hidden = false
      paint()
      el.scrollTop = 0
      place(anchor)
    },
    hide() {
      if (!state.open) return
      stopWatching?.()
      stopWatching = undefined
      state.open = false
      state.match = null
      state.items = []
      state.index = 0
      el.hidden = true
      buttons.length = 0
      el.innerHTML = ''
    },
    move(delta) {
      if (!state.open || state.items.length === 0) return
      const n = state.items.length
      select(((state.index + delta) % n + n) % n)
      reveal()
    },
    current() {
      return state.items[state.index] ?? null
    },
  }

  function place(anchor: Anchor) {
    if (!state.open || !anchor.height) return
    const height = el.scrollHeight + el.offsetHeight - el.clientHeight
    const box = slashLayout(anchor, el.offsetWidth, height, window.innerWidth, window.innerHeight)
    el.style.left = box.left + 'px'
    el.style.top = box.top + 'px'
    el.style.maxHeight = box.maxHeight + 'px'
    reveal()
  }

  function reveal() {
    // 只滚动候选容器，不让 scrollIntoView 连带滚动正文。
    const row = buttons[state.index]
    if (!state.index) el.scrollTop = 0
    if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight
  }

  function select(i: number) {
    const old = buttons[state.index]
    old.classList.remove('on')
    old.setAttribute('aria-selected', 'false')
    state.index = i
    buttons[i].classList.add('on')
    buttons[i].setAttribute('aria-selected', 'true')
  }

  function paint(): void {
    el.innerHTML = ''
    buttons.length = 0
    let section: HTMLElement
    state.items.forEach((item, i) => {
      if (item.group !== state.items[i - 1]?.group) {
        section = document.createElement('div')
        section.setAttribute('role', 'group')
        section.setAttribute('aria-label', item.group)
        const title = document.createElement('div')
        title.className = 'slash-group-title'
        title.textContent = item.group
        section.appendChild(title)
        el.appendChild(section)
      }
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.tabIndex = -1
      btn.setAttribute('role', 'option')
      btn.dataset.cmd = item.cmd
      btn.className = i === state.index ? 'on' : ''
      btn.setAttribute('aria-selected', i === state.index ? 'true' : 'false')
      const label = document.createElement('span')
      label.textContent = item.label
      btn.appendChild(label)
      if (item.accel) {
        const kbd = document.createElement('kbd')
        kbd.textContent = shortcutLabel(item.accel)
        btn.appendChild(kbd)
      }
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        if (e.button === 0 && state.match) onPick(item.cmd, state.match)
      })
      btn.addEventListener('click', (e) => {
        if (!e.detail && state.match) onPick(item.cmd, state.match)
      })
      // 出现、翻转、键盘滚动时，静止指针也可能触发 mouseenter。
      btn.addEventListener('pointermove', () => {
        if (state.index !== i) select(i)
      })
      buttons.push(btn)
      section.appendChild(btn)
    })
  }

  return state
}
