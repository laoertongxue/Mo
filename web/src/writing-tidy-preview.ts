import type { TextChange } from './writing'
import { inTidyRange, type TidyLine, type TidyRange } from './writing-tidy'
import './writing-tidy.css'

function button(label: string) {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = label
  return el
}

function comparison(raw: string, row: TidyLine, after: boolean) {
  const line = document.createElement('div')
  const name = document.createElement('span')
  name.textContent = after ? '整理后' : '原文'
  const text = document.createElement('div')
  let at = row.start
  for (const change of row.changes) {
    text.append(raw.slice(at, change.start))
    const value = after ? change.text : raw.slice(change.start, change.end)
    if (value) {
      const mark = document.createElement(after ? 'ins' : 'del')
      mark.textContent = value
      text.append(mark)
    }
    at = change.end
  }
  text.append(raw.slice(at, row.end))
  line.append(name, text)
  return line
}

// 不把等用户选择的时间放进编辑队列。确认后等写入完成再让编辑器接收输入。
export function showTidyPreview(
  raw: string,
  lines: TidyLine[],
  selection: TidyRange | null,
  block: TidyRange | null,
  apply: (changes: TextChange[]) => Promise<void>,
): Promise<void> {
  const dialog = document.createElement('dialog')
  dialog.className = 'writing-preview writing-tidy'
  dialog.setAttribute('aria-label', '中文排版预览')
  const header = document.createElement('header')
  const title = document.createElement('strong')
  title.textContent = '中文排版预览'
  const scope = document.createElement('select')
  scope.setAttribute('aria-label', '整理范围')
  if (selection) scope.add(new Option('仅选区', 'selection'))
  scope.add(new Option('全文', 'all'))
  if (block) scope.add(new Option('当前块', 'block'))
  header.append(title, scope)
  const hint = document.createElement('p')
  hint.textContent = '调整中英文、数字间距和中文标点。跳过代码、链接、公式等内容。'
  const list = document.createElement('div')
  list.className = 'tidy-lines'
  list.tabIndex = 0
  list.setAttribute('aria-label', '逐行对照')
  const footer = document.createElement('footer')
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  const cancel = button('取消')
  const confirm = button('应用整理')
  cancel.dataset.action = 'cancel'
  confirm.dataset.action = 'apply'
  footer.append(status, cancel, confirm)
  dialog.append(header, hint, list, footer)

  // 长文分批挂载差异。行号不随范围变化，切换范围时保留用户排除的行。
  const skipped = new Set<number>()
  let rows: TidyLine[] = []
  let selected = 0
  let busy = false
  function update() {
    status.textContent = rows.length ? '已选 ' + selected + ' / ' + rows.length + ' 行 · 可一次撤销' : '当前范围无需整理'
    confirm.disabled = !selected || busy
  }
  function showRows(from: number) {
    const end = Math.min(from + 30, rows.length)
    for (const row of rows.slice(from, end)) {
      const item = document.createElement('label')
      const check = document.createElement('input')
      check.type = 'checkbox'
      check.checked = !skipped.has(row.start)
      check.setAttribute('aria-label', '整理第 ' + row.line + ' 行')
      check.onchange = () => {
        if (check.checked) skipped.delete(row.start)
        else skipped.add(row.start)
        selected += check.checked ? 1 : -1
        update()
      }
      const number = document.createElement('span')
      number.append(check, '第 ' + row.line + ' 行')
      item.append(number, comparison(raw, row, false), comparison(raw, row, true))
      list.append(item)
    }
    if (end < rows.length) {
      const more = button('继续查看（还有 ' + (rows.length - end) + ' 行）')
      more.onclick = () => {
        more.remove()
        showRows(end)
        list.querySelectorAll('input')[end]?.focus()
      }
      list.append(more)
    }
  }
  function updateRange() {
    const range = scope.value === 'selection' ? selection : scope.value === 'block' ? block : null
    rows = range ? inTidyRange(lines, range) : lines
    selected = rows.reduce((count, row) => count + Number(!skipped.has(row.start)), 0)
    list.replaceChildren()
    if (rows.length) showRows(0)
    else list.textContent = '没有需要调整的文字，可切换整理范围。'
    list.scrollTop = 0
    update()
  }
  scope.onchange = updateRange
  updateRange()

  cancel.onclick = () => dialog.close()
  dialog.onkeydown = e => e.stopPropagation()
  dialog.oncancel = e => { if (busy) e.preventDefault() }
  dialog.onclick = e => { if (e.target === dialog && !busy) dialog.close() }
  return new Promise((resolve, reject) => {
    confirm.onclick = async () => {
      if (busy || !selected) return
      busy = true
      scope.disabled = cancel.disabled = confirm.disabled = true
      list.inert = true
      status.textContent = '正在应用…'
      try {
        await apply(rows.filter(row => !skipped.has(row.start)).flatMap(row => row.changes))
      } catch (e) {
        reject(e)
      } finally {
        dialog.close()
      }
    }
    dialog.onclose = () => {
      dialog.remove()
      resolve()
    }
    document.body.append(dialog)
    dialog.showModal()
  })
}
