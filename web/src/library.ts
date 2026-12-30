/** 书架：一棵笔记树（分类 / 文件夹 / 标签 / 回收站）。正文仍由编辑器打开。 */

import { hasTag, mergeTagList } from './tags'

export type NoteCard = {
  path: string
  title: string
  preview: string
  modified_ms: number
  tags: string[]
  starred: boolean
}

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'untagged' }
  | { kind: 'starred' }
  | { kind: 'tag'; tag: string }

type Handlers = {
  onOpen: (path: string) => void
  onPickRoot: () => void
  onTrash: () => void
}

type Folder = {
  name: string
  path: string
  folders: Map<string, Folder>
  notes: NoteCard[]
}

const ICON = {
  chevron: '<svg class="tree-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M4 6h6l1.5 2H20v11H4z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M6 4h8l4 4v12H6z"/><path d="M14 4v4h4"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M4 12V5h7l8 8-7 7z"/><circle cx="8" cy="9" r="1"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 4 2.4 5 5.6.8-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.6-.8z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12"/></svg>',
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function createLibrary(h: Handlers) {
  const el = document.createElement('div')
  el.id = 'lib-tree'
  el.tabIndex = -1
  el.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const rows = [...el.querySelectorAll<HTMLButtonElement>('.tree-row')]
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (i < 0) return
    e.preventDefault()
    let next = i
    if (e.key === 'ArrowDown') next = Math.min(rows.length - 1, i + 1)
    else if (e.key === 'ArrowUp') next = Math.max(0, i - 1)
    else if (e.key === 'Home') next = 0
    else next = rows.length - 1
    rows[next]?.focus()
  })
  let notes: NoteCard[] = []
  let root = ''
  let mode: 'folder' | 'vault' = 'folder'
  let active = ''
  const duplicateTitles = new Set<string>()
  let filter: LibraryFilter = { kind: 'all' }
  const collapsed = new Set<string>()
  let notice = ''

  const filtered = (): NoteCard[] => {
    const current = filter
    if (current.kind === 'starred') return notes.filter((n) => n.starred)
    if (current.kind === 'untagged') return notes.filter((n) => n.tags.length === 0)
    if (current.kind === 'tag') return notes.filter((n) => hasTag(n.tags, current.tag))
    return notes
  }

  const insideRoot = (path: string): boolean => {
    const prefix = normPath(root) + '/'
    const file = normPath(path)
    return /^[A-Za-z]:|^\/\//.test(prefix)
      ? file.toLowerCase().startsWith(prefix.toLowerCase())
      : file.startsWith(prefix)
  }

  const findByPath = (path: string): NoteCard | null => {
    const exact = notes.find(n => n.path === path)
    if (exact) return exact
    const normalized = normPath(path)
    if (!/^[A-Za-z]:\/|^\/\//.test(normalized)) return null
    const key = normalized.toLowerCase()
    const matches = notes.filter(n => normPath(n.path).toLowerCase() === key)
    return matches.find(n => normPath(n.path) === normalized) ??
      (matches.length === 1 ? matches[0] : null)
  }

  let activeNote: NoteCard | null = null
  // 只为本次绘制的可见行保留索引。切标签时不销毁整棵书架及每行的 SVG。
  const visibleNotes = new Map<string, HTMLButtonElement>()
  let caption: HTMLElement | undefined
  let outside: HTMLElement | undefined

  function updateOutside() {
    if (!caption) return
    if (mode !== 'vault' || !active || insideRoot(active)) {
      outside?.remove()
      outside = undefined
      return
    }
    if (!outside) {
      outside = document.createElement('strong')
      outside.textContent = '当前文件在库外'
      caption.appendChild(outside)
    }
    outside.title = active
  }

  function highlight(note: NoteCard | null, on: boolean) {
    const button = note && visibleNotes.get(note.path)
    if (!button) return
    button.classList.toggle('on', on)
    if (on) button.setAttribute('aria-current', 'true')
    else button.removeAttribute('aria-current')
  }

  const noteTitle = (note: NoteCard) =>
    note.title.trim() || normPath(note.path).split('/').pop() || '未命名'

  const relPath = (path: string): string => {
    const r = normPath(root)
    const p = normPath(path)
    if (root && insideRoot(path)) return p.slice(r.length + 1)
    return p.split('/').pop() || p
  }

  const buildTree = (): Folder => {
    const top: Folder = { name: '', path: '', folders: new Map(), notes: [] }
    const byPath = new Map<string, Folder>([['', top]])
    for (const n of notes) {
      const parts = relPath(n.path).split('/')
      parts.pop()
      let cur = top
      let acc = ''
      for (const seg of parts) {
        acc = acc ? `${acc}/${seg}` : seg
        let next = byPath.get(acc)
        if (!next) {
          next = { name: seg, path: acc, folders: new Map(), notes: [] }
          byPath.set(acc, next)
          cur.folders.set(seg, next)
        }
        cur = next
      }
      cur.notes.push(n)
    }
    return top
  }

  const countIn = (f: Folder): number => {
    let n = f.notes.length
    for (const sub of f.folders.values()) n += countIn(sub)
    return n
  }

  const row = (cls: string, icon: string, label: string, count = ''): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    b.innerHTML = `<span class="tree-ico">${icon}</span><span class="tree-label"></span>${
      count !== '' ? `<em class="tree-count">${count}</em>` : ''
    }`
    b.querySelector('.tree-label')!.textContent = label
    return b
  }

  const paint = () => {
    // 重绘前记住键盘焦点行与滚动位置；重绘后还回去（书架命令/折叠/筛选不丢焦点）。
    const activeEl = document.activeElement as HTMLElement | null
    const focusKey = activeEl && el.contains(activeEl) ? activeEl.dataset.focusKey : ''
    const prevScroll = el.scrollTop
    visibleNotes.clear()
    caption = outside = undefined
    el.replaceChildren()
    const current = filter
    const tags = mergeTagList(notes.map((n) => n.tags))

    if (!root) {
      const empty = document.createElement('div')
      empty.className = 'lib-empty'
      const p = document.createElement('p')
      p.textContent = '选一个文件夹作为笔记库。里面的 Markdown 会列在这里，正文不会被改写。'
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'lib-pick'
      pick.textContent = '选择笔记目录'
      pick.onclick = () => h.onPickRoot()
      empty.append(p, pick)
      el.appendChild(empty)
      return
    }

    const cap = document.createElement('div')
    cap.className = 'tree-cap tree-root'
    const name = document.createElement('span')
    name.textContent = `${mode === 'vault' ? '笔记库' : '当前目录'} · ${normPath(root).split('/').pop() || root}`
    name.title = root
    cap.appendChild(name)
    caption = cap
    updateOutside()
    el.appendChild(cap)

    if (notice) {
      const n = document.createElement('p')
      n.className = 'lib-notice'
      n.setAttribute('role', 'status')
      n.textContent = notice
      el.appendChild(n)
    }

    const addCat = (
      kind: 'all' | 'untagged' | 'starred',
      label: string,
      icon: string,
      count: number,
      onClick: () => void,
    ) => {
      const on = current.kind === kind
      const b = row('tree-row tree-cat' + (on ? ' on' : ''), icon, label, String(count))
      b.dataset.focusKey = `cat:${kind}`
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
      b.onclick = onClick
      el.appendChild(b)
    }

    addCat('all', '全部笔记', ICON.folder, notes.length, () => setFilter({ kind: 'all' }))
    if (current.kind === 'all') {
      const tree = buildTree()
      if (notes.length === 0) {
        const p = document.createElement('p')
        p.className = 'lib-empty tree-indent'
        p.textContent = '这个目录里还没有 Markdown。'
        el.appendChild(p)
      }
      paintFolder(tree, 1)
    }

    addCat('untagged', '无标签', ICON.tag, notes.filter((n) => n.tags.length === 0).length, () =>
      setFilter({ kind: 'untagged' }),
    )
    if (current.kind === 'untagged') {
      const list = filtered()
      paintNotes(list, 1)
      if (!list.length) {
        const p = document.createElement('p')
        p.className = 'lib-empty tree-indent'
        p.textContent = '没有无标签的笔记。'
        el.appendChild(p)
      }
    }

    addCat('starred', '星标', ICON.star, notes.filter((n) => n.starred).length, () =>
      setFilter({ kind: 'starred' }),
    )
    if (current.kind === 'starred') {
      const list = filtered()
      paintNotes(list, 1)
      if (!list.length) {
        const p = document.createElement('p')
        p.className = 'lib-empty tree-indent'
        p.textContent = '还没有星标笔记。右键笔记可以加星标。'
        el.appendChild(p)
      }
    }

    const trash = row('tree-row', ICON.trash, '回收站')
    trash.dataset.focusKey = 'trash'
    trash.onclick = () => h.onTrash()
    el.appendChild(trash)

    if (tags.length) {
      const tcap = document.createElement('div')
      tcap.className = 'tree-cap'
      tcap.textContent = '标签'
      el.appendChild(tcap)
      for (const tag of tags) {
        const on = current.kind === 'tag' && hasTag([tag], current.tag)
        const b = row(
          'tree-row tree-tag' + (on ? ' on' : ''),
          ICON.tag,
          `#${tag}`,
          String(notes.filter((n) => hasTag(n.tags, tag)).length),
        )
        b.dataset.focusKey = `tag:${tag}`
        b.setAttribute('aria-pressed', on ? 'true' : 'false')
        b.onclick = () => setFilter({ kind: 'tag', tag })
        el.appendChild(b)
        if (on) {
          const list = filtered()
          paintNotes(list, 1)
          if (!list.length) {
            const p = document.createElement('p')
            p.className = 'lib-empty tree-indent'
            p.textContent = '这个标签下还没有笔记。'
            el.appendChild(p)
          }
        }
      }
    }

    const change = row('tree-row tree-change', ICON.folder, mode === 'vault' ? '更换笔记库' : '选择固定笔记库')
    change.dataset.focusKey = 'change'
    change.onclick = () => h.onPickRoot()
    el.appendChild(change)
    // 还滚动位置与焦点（元素已被 replaceChildren 换新，按 focusKey 找回同一行）。
    el.scrollTop = prevScroll
    if (focusKey) {
      const target = [...el.querySelectorAll<HTMLElement>('[data-focus-key]')].find(
        (n) => n.dataset.focusKey === focusKey,
      )
      target?.focus({ preventScroll: true })
    }
  }

  const paintNotes = (list: NoteCard[], depth: number) => {
    for (const note of list) paintNote(note, depth)
  }

  const paintNote = (note: NoteCard, depth: number) => {
    const b = document.createElement('button')
    b.type = 'button'
    const isActive = note === activeNote
    b.className = 'lib-card tree-row tree-note' + (isActive ? ' on' : '')
    b.dataset.path = note.path
    b.dataset.focusKey = `note:${note.path}`
    if (isActive) b.setAttribute('aria-current', 'true')
    b.style.setProperty('--depth', String(depth))
    b.innerHTML = `<span class="tree-ico file">${ICON.file}</span><span class="tree-label"></span>${
      note.starred ? `<span class="tree-star">${ICON.star}</span>` : ''
    }`
    const title = noteTitle(note)
    const path = relPath(note.path)
    const label = b.querySelector('.tree-label')!
    const heading = document.createElement('span')
    heading.textContent = title
    const detail = document.createElement('span')
    detail.className = 'tree-path'
    const filename = document.createElement('bdi')
    filename.dir = 'ltr'
    filename.textContent = path
    detail.appendChild(filename)
    label.append(heading, detail)
    b.classList.toggle('duplicate', duplicateTitles.has(title))
    // 正文标题不随文件改名而变，二者不同时也让用户看到实际文件名。
    const stem = path.split('/').pop()!.replace(/\.(md|markdown|mdown|mkd)$/i, '')
    b.classList.toggle('has-heading', stem !== title)
    b.title = `${title} — ${path}`
    b.setAttribute('aria-label', b.title)
    const file = note.path
    b.onclick = () => h.onOpen(file)
    visibleNotes.set(file, b)
    el.appendChild(b)
  }

  const paintFolder = (f: Folder, depth: number) => {
    const dirs = [...f.folders.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    for (const sub of dirs) {
      const open = !collapsed.has(sub.path)
      const b = row(
        'tree-row tree-folder' + (open ? ' open' : ''),
        ICON.chevron + ICON.folder,
        sub.name,
        String(countIn(sub)),
      )
      b.style.setProperty('--depth', String(depth))
      b.title = sub.path
      if (depth > 10) b.querySelector('.tree-label')!.textContent = `第 ${depth} 层 · ${sub.name}`
      b.dataset.focusKey = `folder:${sub.path}`
      b.setAttribute('aria-expanded', open ? 'true' : 'false')
      b.onclick = () => {
        if (collapsed.has(sub.path)) collapsed.delete(sub.path)
        else collapsed.add(sub.path)
        paint()
      }
      el.appendChild(b)
      if (open) paintFolder(sub, depth + 1)
    }
    for (const note of f.notes) paintNote(note, depth)
  }

  const setFilter = (next: LibraryFilter) => {
    filter = next
    paint()
  }

  return {
    el,
    setOpen(on: boolean) {
      el.hidden = !on
    },
    setRoot(path: string, nextMode: 'folder' | 'vault' = 'folder') {
      if (path === root && nextMode === mode && el.firstElementChild) return
      mode = nextMode
      if (path !== root) {
        // 换目录/换库后不沿用旧筛选和折叠（否则可能显示空白/误折叠）。
        filter = { kind: 'all' }
        collapsed.clear()
        notice = ''
      }
      root = path
      paint()
    },
    setNotice(text: string) {
      if (text === notice) return
      notice = text
      paint()
    },
    setNotes(next: NoteCard[]) {
      // 保存会更新摘要和时间。只要显示、排序、筛选所需字段未变，沿用原行和焦点。
      const unchanged = notes.length === next.length && next.every((note, i) => {
        const prior = notes[i]
        return note.path === prior.path && note.title === prior.title && note.starred === prior.starred &&
          note.tags.length === prior.tags.length && note.tags.every((tag,j) => tag === prior.tags[j])
      })
      notes = next
      activeNote = findByPath(active)
      if (unchanged && el.firstElementChild) return
      duplicateTitles.clear()
      const seen = new Set<string>()
      for (const note of next) {
        const title = noteTitle(note)
        if (seen.has(title)) duplicateTitles.add(title)
        seen.add(title)
      }
      // 上次选中的标签在新库里不存在时回到全部笔记，避免空白无解释。
      if (filter.kind === 'tag' && !next.some((n) => hasTag(n.tags, (filter as { tag: string }).tag))) {
        filter = { kind: 'all' }
      }
      paint()
    },
    focusActive() {
      // 主动定位时只展开当前路径，其他目录保留原折叠状态。
      if (!el.querySelector('.lib-card.on') && activeNote) {
        const parts = relPath(activeNote.path).split('/')
        parts.pop()
        while (parts.length) {
          collapsed.delete(parts.join('/'))
          parts.pop()
        }
        setFilter({ kind: 'all' })
      }
      const target =
        el.querySelector<HTMLElement>('.lib-card.on') ??
        el.querySelector<HTMLElement>('.tree-row.on') ??
        el.querySelector<HTMLElement>('.tree-row') ??
        el.querySelector<HTMLElement>('button')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    },
    setActive(path: string) {
      if (active === path) return
      active = path
      const next = findByPath(path)
      if (activeNote !== next) {
        highlight(activeNote, false)
        activeNote = next
        highlight(activeNote, true)
      }
      updateOutside()
    },
    getNotes(): NoteCard[] {
      return notes
    },
    findByPath,
    relPathOf(path: string): string {
      return relPath(path)
    },
    match(q: string): NoteCard[] {
      const s = q.trim().toLowerCase()
      if (!s) return []
      // 只匹配标题与相对路径（不把用户名/根目录名当命中）；不静默截断。
      return notes.filter(
        (n) => (n.title || '').toLowerCase().includes(s) || relPath(n.path).toLowerCase().includes(s),
      )
    },
  }
}
