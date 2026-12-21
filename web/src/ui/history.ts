import { historyRows } from '../writing.ts'
import { askInApp } from './dialogs'
import { openModal } from './modal'

/** 历史版本记录（Rust `HistoryVersion`）。 */
export type HistoryVersionInfo = {
  id: string
  ts: number
  size: number
  source: string
}

export type HistoryPanelHandlers = {
  list: (path: string) => Promise<HistoryVersionInfo[]>
  read: (path: string, id: string) => Promise<string>
  restore: (path: string, id: string) => Promise<void>
  remove: (path: string, id: string) => Promise<void>
  trashed: (path: string) => Promise<HistoryVersionInfo[]>
  untrash: (path: string, id: string) => Promise<void>
  capture: (path: string) => Promise<void>
  current: (path: string) => Promise<string>
}

function historySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function historySource(source: string): string {
  if (source === 'manual') return '手动'
  if (source === 'save-as') return '另存前'
  return '保存前'
}

/** 版本历史弹窗：本地快照列表 + 源码预览 + 恢复。 */
export function createHistoryPanel(h: HistoryPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'history-panel'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  el.setAttribute('aria-labelledby', 'history-title')
  let dispose: (() => void) | null = null

  const box = document.createElement('div')
  box.className = 'history-box'
  const head = document.createElement('div')
  head.className = 'history-head'
  const headText = document.createElement('div')
  const title = document.createElement('h3')
  title.id = 'history-title'
  title.textContent = '版本历史'
  const sub = document.createElement('p')
  sub.className = 'history-sub'
  headText.appendChild(title)
  headText.appendChild(sub)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-close'
  close.textContent = '×'
  close.title = '关闭'
  close.setAttribute('aria-label', '关闭版本历史')
  close.onclick = () => hide()
  head.appendChild(headText)
  head.appendChild(close)

  const toolbar = document.createElement('div')
  toolbar.className = 'history-toolbar'
  const capture = document.createElement('button')
  capture.type = 'button'
  capture.className = 'history-action'
  capture.textContent = '保存当前版本'
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'history-action ghost'
  refresh.textContent = '刷新'
  const count = document.createElement('span')
  count.className = 'history-count'
  const bin = document.createElement('button')
  bin.type = 'button'
  bin.className = 'history-action ghost'
  bin.textContent = '版本回收站'
  let trashMode = false
  bin.onclick = () => {
    trashMode = !trashMode
    bin.textContent = trashMode ? '返回版本列表' : '版本回收站'
    void load()
  }
  toolbar.appendChild(capture)
  toolbar.appendChild(refresh)
  toolbar.appendChild(bin)
  toolbar.appendChild(count)

  const body = document.createElement('div')
  body.className = 'history-body'
  const list = document.createElement('div')
  list.className = 'history-list'
  const preview = document.createElement('div')
  preview.className = 'history-preview'
  preview.hidden = true
  const previewHead = document.createElement('div')
  previewHead.className = 'history-preview-head'
  const previewTitle = document.createElement('span')
  const previewRestore = document.createElement('button')
  previewRestore.type = 'button'
  previewRestore.className = 'history-action'
  previewRestore.textContent = '恢复此版本'
  const previewCompare = document.createElement('button')
  previewCompare.type = 'button'
  previewCompare.className = 'history-action ghost'
  previewCompare.textContent = '对比当前'
  const previewClose = document.createElement('button')
  previewClose.type = 'button'
  previewClose.className = 'history-action ghost'
  previewClose.textContent = '关闭预览'
  previewHead.appendChild(previewTitle)
  previewHead.appendChild(previewCompare)
  previewHead.appendChild(previewRestore)
  previewHead.appendChild(previewClose)
  const previewText = document.createElement('pre')
  previewText.className = 'history-preview-text'
  const compare = document.createElement('div')
  compare.className = 'history-compare'
  compare.hidden = true
  const compareLeft = document.createElement('pre')
  const compareRight = document.createElement('pre')
  compare.appendChild(compareLeft)
  compare.appendChild(compareRight)
  for (const [a, b] of [
    [compareLeft, compareRight],
    [compareRight, compareLeft],
  ]) {
    a.onscroll = () => {
      if (b.scrollTop !== a.scrollTop) b.scrollTop = a.scrollTop
    }
  }
  preview.appendChild(previewHead)
  preview.appendChild(previewText)
  preview.appendChild(compare)
  body.appendChild(list)
  body.appendChild(preview)

  const foot = document.createElement('div')
  foot.className = 'history-foot'
  const footNote = document.createElement('span')
  footNote.textContent = '版本只在本机 · 保留策略见设置'
  foot.appendChild(footNote)

  box.appendChild(head)
  box.appendChild(toolbar)
  box.appendChild(body)
  box.appendChild(foot)
  el.appendChild(box)

  let path = ''
  let versions: HistoryVersionInfo[] = []
  let previewId = ''

  function hide(): void {
    if (el.hidden) return
    el.hidden = true
    const d = dispose
    dispose = null
    d?.()
    preview.hidden = true
    compare.hidden = true
    previewId = ''
  }

  function dateLabel(ts: number): string {
    const d = new Date(ts)
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  }

  function render(previewTextValue = ''): void {
    list.textContent = ''
    count.textContent = versions.length ? `${versions.length} 个版本` : ''
    if (versions.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'history-empty'
      empty.textContent = trashMode
        ? '回收站里没有版本。删掉的版本会留在这里，可以放回。'
        : '还没有版本。保存一次当前文件后，下一次保存前会自动留一版。'
      list.appendChild(empty)
      return
    }
    for (const v of versions) {
      const row = document.createElement('div')
      row.className = 'history-row'
      if (v.id === previewId) row.classList.add('on')
      const when = document.createElement('span')
      when.className = 'history-time'
      when.textContent = dateLabel(v.ts)
      const meta = document.createElement('span')
      meta.className = 'history-meta'
      meta.textContent = `${historySource(v.source)} · ${historySize(v.size)}`
      const actions = document.createElement('span')
      actions.className = 'history-row-actions'
      const view = document.createElement('button')
      view.type = 'button'
      view.textContent = '预览'
      view.onclick = (e) => {
        e.stopPropagation()
        void openPreview(v.id)
      }
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.textContent = '恢复'
      restore.onclick = (e) => {
        e.stopPropagation()
        void restoreVersion(v.id)
      }
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = trashMode ? '放回' : '删除'
      del.className = 'danger'
      del.onclick = (e) => {
        e.stopPropagation()
        if (trashMode) void putBack(v.id)
        else void removeVersion(v.id)
      }
      actions.appendChild(view)
      actions.appendChild(restore)
      actions.appendChild(del)
      row.appendChild(when)
      row.appendChild(meta)
      row.appendChild(actions)
      row.onclick = () => void openPreview(v.id)
      list.appendChild(row)
    }
    if (previewTextValue) previewText.textContent = previewTextValue
  }

  async function load(): Promise<void> {
    if (!path) return
    try {
      versions = trashMode ? await h.trashed(path) : await h.list(path)
      render()
    } catch (e) {
      versions = []
      list.textContent = ''
      const err = document.createElement('div')
      err.className = 'history-empty'
      err.textContent = `读取版本失败：${String(e)}`
      list.appendChild(err)
    }
  }

  async function openPreview(id: string): Promise<void> {
    try {
      previewId = id
      preview.hidden = false
      previewText.hidden = false
      compare.hidden = true
      previewTitle.textContent = '历史版本预览'
      const text = await h.read(path, id)
      if (previewId !== id) return
      previewText.textContent = text
      previewRestore.onclick = () => void restoreVersion(id)
      render()
    } catch (e) {
      footNote.textContent = `读取版本失败：${String(e)}`
    }
  }

  let comparison = 0
  async function compareVersion(id: string): Promise<void> {
    const gen = ++comparison
    try {
      const [oldText, nowText] = await Promise.all([h.read(path, id), h.current(path)])
      if (previewId !== id || gen !== comparison) return
      const { left, right, rows, added, removed } = historyRows(oldText, nowText)
      const sides = [compareLeft, compareRight]
      for (const target of sides) target.replaceChildren()
      let cursor = 0
      function append() {
        if (previewId !== id || gen !== comparison || compare.hidden) return
        const stop = Math.min(rows.length, cursor + 400)
        for (; cursor < stop; cursor++) {
          const { old, now, same } = rows[cursor]
          for (const [k, n] of [old, now].entries()) {
            const span = document.createElement('span')
            span.className = same ? 'same' : k ? 'added' : 'removed'
            const sign = same ? ' ' : k ? '+' : '−'
            span.textContent =
              n === undefined ? '\n' : sign + String(n + 1).padStart(5, ' ') + '  ' + (k ? right : left)[n] + '\n'
            sides[k].append(span)
          }
        }
        if (cursor < rows.length) requestAnimationFrame(append)
      }
      previewText.hidden = true
      compare.hidden = false
      previewTitle.textContent = '历史 −' + removed + ' 行  /  当前 +' + added + ' 行'
      append()
    } catch (e) {
      footNote.textContent = `对比失败：${String(e)}`
    }
  }

  async function restoreVersion(id: string): Promise<void> {
    if (!(await askInApp('恢复这个版本？当前内容会变成未保存修改，可以撤销。', '恢复'))) return
    try {
      await h.restore(path, id)
      footNote.textContent = '恢复的版本还没有写入文件'
      preview.hidden = true
      previewId = ''
      await load()
    } catch (e) {
      footNote.textContent = `恢复失败：${String(e)}`
    }
  }

  async function removeVersion(id: string): Promise<void> {
    const ok = await askInApp('把这个版本移入版本回收站？文件还在，可以再放回。', '移入回收站')
    if (!ok) return
    try {
      await h.remove(path, id)
      if (previewId === id) preview.hidden = true
      await load()
      footNote.textContent = '已移入版本回收站'
    } catch (e) {
      footNote.textContent = `删除失败：${String(e)}`
    }
  }

  async function putBack(id: string): Promise<void> {
    try {
      await h.untrash(path, id)
      await load()
      footNote.textContent = '已放回版本列表'
    } catch (e) {
      footNote.textContent = `放回失败：${String(e)}`
    }
  }

  capture.onclick = async () => {
    if (!path) return
    try {
      await h.capture(path)
      await load()
      footNote.textContent = '已保存当前版本'
    } catch (e) {
      footNote.textContent = `保存版本失败：${String(e)}`
    }
  }
  refresh.onclick = () => void load()
  previewCompare.onclick = () => {
    if (previewId) void compareVersion(previewId)
  }
  previewClose.onclick = () => {
    preview.hidden = true
    compare.hidden = true
    previewId = ''
    render()
  }
  el.onclick = (e) => {
    if (e.target === el) hide()
  }

  return {
    el,
    show(docPath: string, label: string): void {
      path = docPath
      sub.textContent = label
      preview.hidden = true
      previewId = ''
      el.hidden = false
      if (!dispose) dispose = openModal(el, hide)
      void load()
    },
    close: hide,
    get visible(): boolean {
      return !el.hidden
    },
  }
}
