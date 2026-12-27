/** 大纲浮层（右侧，只跟当前文档走）。 */
export function createOutlinePanel(onPick: (block: number) => void, onClose: () => void) {
  const el = document.createElement('aside')
  el.id = 'outline-panel'
  el.setAttribute('aria-label', '大纲')
  el.hidden = true
  const title = document.createElement('div')
  title.className = 'panel-title'
  const head = document.createElement('span')
  head.className = 'outline-head'
  const label = document.createElement('span')
  label.textContent = '大纲'
  const count = document.createElement('span')
  count.className = 'outline-count'
  count.textContent = ''
  head.appendChild(label)
  head.appendChild(count)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'panel-x outline-close'
  close.textContent = '×'
  close.title = '关闭大纲'
  close.setAttribute('aria-label', '关闭大纲')
  close.onclick = () => onClose()
  title.appendChild(head)
  title.appendChild(close)
  const list = document.createElement('div')
  list.className = 'outline-list'
  el.appendChild(title)
  el.appendChild(list)
  const rows: { block: number; el: HTMLElement }[] = []

  let current: HTMLElement | undefined
  let currentIndex = -1
  let cursor = -1
  function moveTo(index: number, focus = false): void {
    const row = rows[index]?.el
    if (!row) return
    if (cursor !== index) {
      if (cursor >= 0) rows[cursor].el.tabIndex = -1
      cursor = index
      row.tabIndex = 0
    }
    if (focus) row.focus({ preventScroll: true })
    // 只滚动大纲，避免长文跳动；已经可见时不改滚动位置。
    if (el.hidden || !list.clientHeight) return
    const bounds = list.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  }

  list.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
    let index = cursor
    switch (e.key) {
      case 'ArrowUp': index--; break
      case 'ArrowDown': index++; break
      case 'Home': index = 0; break
      case 'End': index = rows.length - 1; break
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
    moveTo(Math.max(0, Math.min(rows.length - 1, index)), true)
  })
  list.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && list.contains(e.relatedTarget)) return
    moveTo(Math.max(0, currentIndex))
  })

  return {
    el,
    toggle(): void {
      el.hidden = !el.hidden
    },
    setOpen(open: boolean): void {
      el.hidden = !open
    },
    get visible(): boolean {
      return !el.hidden
    },
    /** 高亮当前块之前最近的标题。 */
    setCurrent(block: number): void {
      // 标题已按块序排列。连续输入通常仍在同一章节，不逐行写 class 和 ARIA。
      let lo = 0
      let hi = rows.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (rows[mid].block <= block) lo = mid + 1
        else hi = mid
      }
      const next = rows[lo - 1]?.el
      if (next === current) return
      current?.classList.remove('cur')
      current?.removeAttribute('aria-current')
      next?.classList.add('cur')
      next?.setAttribute('aria-current', 'location')
      currentIndex = lo - 1
      current = next
      if (!list.contains(document.activeElement)) moveTo(Math.max(0, lo - 1))
    },
    /** 填大纲：每项 {level, text, block}。 */
    setItems(items: { level: number; text: string; block: number }[]): void {
      if (items.length && items.length === rows.length && items.every((item, i) =>
        rows[i].block === item.block && rows[i].el.title === item.text &&
        rows[i].el.dataset.level === String(item.level))) return
      const restoreFocus = list.contains(document.activeElement)
      const previous = cursor
      cursor = -1
      currentIndex = -1
      current = undefined
      list.textContent = ''
      rows.length = 0
      count.textContent = items.length ? `${items.length} 项` : ''
      if (items.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'panel-empty'
        empty.textContent = '本文档没有标题'
        list.appendChild(empty)
        if (restoreFocus) close.focus()
        return
      }
      for (const it of items) {
        // 真实 button：可 Tab 聚焦、Enter/Space 跳转；cur 状态加 aria-current。
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'outline-row'
        const index = rows.length
        row.tabIndex = -1
        row.onfocus = () => {
          if (cursor !== index) moveTo(index)
        }
        row.dataset.level = String(Math.max(1, Math.min(6, it.level)))
        row.dataset.block = String(it.block)
        row.textContent = it.text
        row.title = it.text
        row.onclick = () => onPick(it.block)
        list.appendChild(row)
        rows.push({ block: it.block, el: row })
      }
      if (restoreFocus) moveTo(Math.min(previous, rows.length - 1), true)
      else {
        cursor = 0
        rows[0].el.tabIndex = 0
      }
    },
  }
}
