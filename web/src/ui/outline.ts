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
    /** 高亮当前块之前最近的一级标题。 */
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
      current = next
    },
    /** 填大纲：每项 {level, text, block}。 */
    setItems(items: { level: number; text: string; block: number }[]): void {
      if (items.length && items.length === rows.length && items.every((item, i) =>
        rows[i].block === item.block && rows[i].el.title === item.text &&
        rows[i].el.dataset.level === String(item.level))) return
      current = undefined
      list.textContent = ''
      rows.length = 0
      count.textContent = items.length ? `${items.length} 项` : ''
      if (items.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'panel-empty'
        empty.textContent = '本文档没有标题'
        list.appendChild(empty)
        return
      }
      for (const it of items) {
        // 真实 button：可 Tab 聚焦、Enter/Space 跳转；cur 状态加 aria-current。
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'outline-row'
        row.dataset.level = String(Math.max(1, Math.min(6, it.level)))
        row.dataset.block = String(it.block)
        row.textContent = it.text
        row.title = it.text
        row.onclick = () => onPick(it.block)
        list.appendChild(row)
        rows.push({ block: it.block, el: row })
      }
    },
  }
}
