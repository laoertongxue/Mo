import { askInApp } from './dialogs'
import { openModal } from './modal'

/** 回收站条目（Rust `app::trash::TrashEntry`）。 */
export type TrashEntryInfo = {
  id: string
  is_draft?: boolean
  original_path: string
  name: string
  deleted_at: number
  size: number
}

export type TrashPanelHandlers = {
  list: () => Promise<TrashEntryInfo[]>
  restore: (id: string) => Promise<string>
  purge: (id: string) => Promise<void>
  open: (path: string) => Promise<void>
}

function trashSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 文件回收站：软删除文件、恢复、彻底删除。 */
export function createTrashPanel(h: TrashPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'trash-panel'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  el.setAttribute('aria-labelledby', 'trash-title')
  let dispose: (() => void) | null = null
  const box = document.createElement('div')
  box.className = 'trash-box'
  const head = document.createElement('div')
  head.className = 'trash-head'
  const text = document.createElement('div')
  const title = document.createElement('h3')
  title.id = 'trash-title'
  title.textContent = '回收站'
  const sub = document.createElement('p')
  sub.textContent = '草稿恢复到首页，文件恢复到原目录。回收站不参与同步。'
  text.appendChild(title)
  text.appendChild(sub)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-close'
  close.textContent = '×'
  close.setAttribute('aria-label', '关闭回收站')
  close.onclick = () => hide()
  head.appendChild(text)
  head.appendChild(close)

  const list = document.createElement('div')
  list.className = 'trash-list'
  const foot = document.createElement('div')
  foot.className = 'trash-foot'
  const count = document.createElement('span')
  foot.appendChild(count)
  box.appendChild(head)
  box.appendChild(list)
  box.appendChild(foot)
  el.appendChild(box)

  let revision = 0
  let session = 0
  const pending = new Set<string>()
  count.setAttribute('role', 'status')

  function hide(): void {
    if (el.hidden) return
    session++
    revision++
    el.hidden = true
    const d = dispose
    dispose = null
    d?.()
  }

  function label(ts: number): string {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  async function load(): Promise<void> {
    const request = ++revision
    count.textContent = ''
    list.textContent = ''
    let entries: TrashEntryInfo[] = []
    try {
      entries = await h.list()
    } catch (e) {
      if (request !== revision) return
      const err = document.createElement('div')
      err.className = 'trash-empty'
      err.textContent = `读取回收站失败：${String(e)}`
      list.appendChild(err)
      return
    }
    if (request !== revision) return
    count.textContent = entries.length ? `${entries.length} 项` : ''
    if (entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'trash-empty'
      empty.textContent = '回收站是空的。'
      list.appendChild(empty)
      return
    }
    for (const entry of entries) {
      const row = document.createElement('div')
      row.className = 'trash-row'
      const info = document.createElement('div')
      info.className = 'trash-info'
      const name = document.createElement('span')
      name.className = 'trash-name'
      name.textContent = entry.name
      const path = document.createElement('span')
      path.className = 'trash-path'
      path.textContent = entry.is_draft ? '未保存草稿 · 可恢复为独立副本' : entry.original_path
      const meta = document.createElement('span')
      meta.className = 'trash-meta'
      meta.textContent = `${label(entry.deleted_at)} · ${trashSize(entry.size)}`
      info.appendChild(name)
      info.appendChild(path)
      info.appendChild(meta)
      const actions = document.createElement('div')
      actions.className = 'trash-actions'
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.className = 'history-action'
      restore.textContent = '恢复'
      const purge = document.createElement('button')
      purge.type = 'button'
      purge.className = 'history-action ghost'
      purge.textContent = '彻底删除'
      const disable = (busy: boolean) => {
        restore.disabled = purge.disabled = busy
      }
      disable(pending.has(entry.id))
      const run = async (remove: boolean) => {
        if (pending.has(entry.id) || request !== revision) return
        const started = session
        pending.add(entry.id)
        disable(true)
        let restored = ''
        let error = ''
        try {
          if (remove) {
            if (!(await askInApp(`彻底删除「${entry.name}」？删除后无法恢复。`, '彻底删除'))) return
            if (request !== revision) return
            await h.purge(entry.id)
          } else {
            restored = await h.restore(entry.id)
          }
        } catch (e) {
          error = `${remove ? '删除' : '恢复'}失败：${String(e)}`
        } finally {
          pending.delete(entry.id)
          disable(false)
          if (request !== revision && !el.hidden) await load()
        }
        if (started !== session) return
        if (error) {
          count.textContent = error
          return
        }
        if (request === revision) await load()
        if (!remove && entry.is_draft && started === session) {
          count.textContent = '草稿已恢复到首页的「未保存草稿」'
          return
        }
        if (!restored || started !== session) return
        try {
          await h.open(restored)
          if (started === session) hide()
        } catch (e) {
          if (started === session) count.textContent = `已恢复至 ${restored}，打开失败：${String(e)}`
        }
      }
      restore.onclick = () => run(false)
      purge.onclick = () => run(true)
      actions.appendChild(restore)
      actions.appendChild(purge)
      row.appendChild(info)
      row.appendChild(actions)
      list.appendChild(row)
    }
  }

  el.onclick = (e) => {
    if (e.target === el) hide()
  }

  return {
    el,
    show(): void {
      el.hidden = false
      if (!dispose) dispose = openModal(el, hide)
      void load()
    },
    close: hide,
    refresh: load,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
