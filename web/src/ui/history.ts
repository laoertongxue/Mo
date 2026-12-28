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
  capture.textContent = '留存磁盘版本'
  capture.title = '记录文件上次保存的内容，不包含未保存的修改'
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
    capture.hidden = trashMode
    footNote.textContent = trashMode ? '放回后可在版本列表中查看，不会修改文稿' : defaultNote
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
  compareLeft.setAttribute('aria-label', '历史版本')
  compareRight.setAttribute('aria-label', '当前文稿')
  compare.appendChild(compareLeft)
  compare.appendChild(compareRight)
  for (const [a, b] of [
    [compareLeft, compareRight],
    [compareRight, compareLeft],
  ]) {
    a.onscroll = () => {
      if (b.scrollTop !== a.scrollTop) b.scrollTop = a.scrollTop
      // 一边有更长的行时，另一边触底不能把正在拖动的一边拉回去。
      if (a.scrollLeft !== b.scrollLeft && a.scrollLeft <= b.scrollWidth - b.clientWidth) b.scrollLeft = a.scrollLeft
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
  const defaultNote = '版本仅保存在本机。留存磁盘版本不包含未保存的修改。'
  footNote.textContent = defaultNote
  footNote.setAttribute('role', 'status')
  foot.appendChild(footNote)

  box.appendChild(head)
  box.appendChild(toolbar)
  box.appendChild(body)
  box.appendChild(foot)
  el.appendChild(box)

  let path = ''
  let versions: HistoryVersionInfo[] = []
  let previewId = ''
  let generation = 0
  let comparison = 0

  function clearPreview() {
    comparison++
    preview.hidden = compare.hidden = true
    previewId = ''
    previewText.textContent = ''
    compareLeft.replaceChildren()
    compareRight.replaceChildren()
    previewRestore.onclick = null
    previewRestore.disabled = previewCompare.disabled = true
    list.querySelector('.on')?.classList.remove('on')
  }

  function hide(): void {
    if (el.hidden) return
    el.hidden = true
    const d = dispose
    dispose = null
    d?.()
    generation++
    clearPreview()
    list.replaceChildren()
    versions = []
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

  function render(): void {
    list.textContent = ''
    count.textContent = versions.length ? `${versions.length} 个版本` : ''
    if (versions.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'history-empty'
      empty.textContent = trashMode
        ? '回收站里没有版本。删掉的版本会留在这里，可以放回。'
        : '还没有历史版本。下次保存时会保留上一版，也可以现在留存磁盘版本。'
      list.appendChild(empty)
      return
    }
    for (const v of versions) {
      const row = document.createElement('div')
      row.className = 'history-row'
      row.dataset.version = v.id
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
      if (!trashMode) del.className = 'danger'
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
  }

  async function load(): Promise<void> {
    if (!path || el.hidden) return
    const request = ++generation
    clearPreview()
    list.replaceChildren()
    count.textContent = '正在读取…'
    try {
      const rows = trashMode ? await h.trashed(path) : await h.list(path)
      if (generation !== request) return
      versions = rows
      render()
    } catch (e) {
      if (generation !== request) return
      count.textContent = ''
      versions = []
      list.textContent = ''
      const err = document.createElement('div')
      err.className = 'history-empty'
      err.textContent = `读取版本失败：${String(e)}`
      list.appendChild(err)
    }
  }

  async function openPreview(id: string): Promise<void> {
    clearPreview()
    const request = comparison
    const row = [...list.children].find(e => (e as HTMLElement).dataset.version === id)
    row?.classList.add('on')
    try {
      previewId = id
      preview.hidden = false
      previewText.hidden = false
      compare.hidden = true
      previewTitle.textContent = '正在读取版本…'
      const text = await h.read(path, id)
      if (previewId !== id || comparison !== request) return
      previewTitle.textContent = '历史版本预览'
      previewText.textContent = text
      previewText.scrollTop = 0
      previewRestore.disabled = previewCompare.disabled = false
      previewRestore.onclick = () => void restoreVersion(id)
    } catch (e) {
      if (previewId !== id || comparison !== request) return
      previewTitle.textContent = '版本暂时不可用'
      previewText.textContent = `读取版本失败：${String(e)}`
    }
  }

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
      if (previewId !== id || gen !== comparison) return
      footNote.textContent = `对比失败：${String(e)}`
    }
  }

  async function restoreVersion(id: string): Promise<void> {
    const request = generation
    if (!(await askInApp('恢复这个版本？当前内容会变成未保存修改，可以撤销。', '恢复'))) return
    if (generation !== request) return
    try {
      await h.restore(path, id)
      if (generation !== request) return
      footNote.textContent = '恢复的版本还没有写入文件'
      preview.hidden = true
      previewId = ''
      await load()
    } catch (e) {
      if (generation === request) footNote.textContent = `恢复失败：${String(e)}`
    }
  }

  async function removeVersion(id: string): Promise<void> {
    const request = generation
    const ok = await askInApp('把这个版本移入版本回收站？文件还在，可以再放回。', '移入回收站')
    if (!ok || generation !== request) return
    try {
      await h.remove(path, id)
      if (generation !== request) return
      footNote.textContent = '已移入版本回收站'
      await load()
    } catch (e) {
      if (generation === request) footNote.textContent = `删除失败：${String(e)}`
    }
  }

  async function putBack(id: string): Promise<void> {
    const request = generation
    try {
      await h.untrash(path, id)
      if (generation !== request) return
      footNote.textContent = '已放回版本列表'
      await load()
    } catch (e) {
      if (generation === request) footNote.textContent = `放回失败：${String(e)}`
    }
  }

  capture.onclick = async () => {
    if (!path || capture.disabled) return
    const request = generation
    capture.disabled = true
    try {
      await h.capture(path)
      if (generation !== request) return
      footNote.textContent = '已留存磁盘版本'
      await load()
    } catch (e) {
      if (generation === request) footNote.textContent = `保存版本失败：${String(e)}`
    } finally {
      capture.disabled = false
    }
  }
  refresh.onclick = () => void load()
  previewCompare.onclick = () => {
    if (previewId) void compareVersion(previewId)
  }
  previewClose.onclick = () => {
    const trigger = list.querySelector<HTMLButtonElement>('.history-row.on button')
    clearPreview()
    trigger?.focus({ preventScroll: true })
  }
  el.onclick = (e) => {
    if (e.target === el) hide()
  }

  return {
    el,
    show(docPath: string, label: string): void {
      path = docPath
      sub.textContent = label
      trashMode = false
      capture.hidden = false
      bin.textContent = '版本回收站'
      footNote.textContent = defaultNote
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
