/** 查找替换面板的回调。 */
export type SearchPanelHandlers = {
  /** 查找框内容变了（已去抖）。 */
  onInvalidate?: () => void
  onQuery: (q: string) => void
  onClose: () => void
  onPrev: () => void
  onNext: () => void
  /** 替换当前命中。 */
  onReplace: () => void
  /** 替换全部命中。 */
  onReplaceAll: () => void
}

/**
 * 查找替换面板。
 *
 * 结果列表点一下 = 选中该命中（面板**不关**，还要接着替换）；
 * 「替换」改当前命中，「全部替换」改全部命中。
 */
export function createSearchPanel(h: SearchPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'search-panel'
  el.hidden = true
  const bar = document.createElement('div')
  bar.className = 'panel-bar'
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = '在本文查找'
  input.setAttribute('aria-label', '在本文查找')
  input.className = 'panel-input'
  const count = document.createElement('span')
  count.setAttribute('role', 'status')
  count.className = 'panel-count'
  const close = document.createElement('button')
  close.textContent = '×'
  close.className = 'panel-x'
  close.setAttribute('aria-label', '关闭查找')
  close.onclick = () => h.onClose()
  bar.appendChild(input)
  bar.appendChild(count)
  bar.appendChild(close)

  // 替换行
  const repBar = document.createElement('div')
  repBar.className = 'panel-bar'
  const replaceInput = document.createElement('input')
  replaceInput.type = 'text'
  replaceInput.placeholder = '替换为…（留空 = 删除）'
  replaceInput.setAttribute('aria-label', '替换为（留空删除）')
  replaceInput.className = 'panel-input'
  const repBtn = document.createElement('button')
  repBtn.textContent = '替换'
  repBtn.className = 'panel-btn'
  repBtn.onclick = () => h.onReplace()
  const repAllBtn = document.createElement('button')
  repAllBtn.textContent = '全部替换'
  repAllBtn.className = 'panel-btn'
  repAllBtn.onclick = () => h.onReplaceAll()
  repBar.appendChild(replaceInput)
  repBar.appendChild(repBtn)
  repBar.appendChild(repAllBtn)

  // 上一个 / 下一个
  const navBar = document.createElement('div')
  navBar.className = 'panel-bar'
  const prevBtn = document.createElement('button')
  prevBtn.textContent = '↑ 上一个'
  prevBtn.className = 'panel-btn'
  prevBtn.onclick = () => h.onPrev()
  const nextBtn = document.createElement('button')
  nextBtn.textContent = '↓ 下一个'
  nextBtn.className = 'panel-btn'
  nextBtn.onclick = () => h.onNext()
  navBar.appendChild(prevBtn)
  navBar.appendChild(nextBtn)
  let caseSensitive = false
  let wholeWord = false
  let useRegex = false
  const flagBar = document.createElement('div')
  flagBar.className = 'panel-bar'
  const flagButtons: HTMLButtonElement[] = []
  for (const [key, label] of [
    ['case', '区分大小写'],
    ['word', '整词'],
    ['re', '正则'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'panel-btn'
    b.textContent = label
    b.setAttribute('aria-pressed', 'false')
    b.onclick = () => {
      if (key === 'case') caseSensitive = !caseSensitive
      if (key === 'word') wholeWord = !wholeWord
      if (key === 're') useRegex = !useRegex
      const on = key === 'case' ? caseSensitive : key === 'word' ? wholeWord : useRegex
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
      clearTimeout(timer)
      h.onQuery(input.value)
    }
    flagBar.appendChild(b)
    flagButtons.push(b)
  }

  // 点按钮**不许抢焦点**：焦点留在查找框里，用户才能接着打字。
  for (const b of [repBtn, repAllBtn, prevBtn, nextBtn, ...flagButtons]) {
    b.addEventListener('mousedown', (e) => e.preventDefault())
  }

  const list = document.createElement('div')
  list.className = 'panel-list'
  el.appendChild(bar)
  el.appendChild(flagBar)
  el.appendChild(repBar)
  el.appendChild(navBar)
  el.appendChild(list)
  const replaceNote = document.createElement('p')
  replaceNote.id = 'search-replace-note'
  replaceNote.className = 'settings-note'
  replaceNote.textContent = '只查这一篇。侧栏「筛文件」按文件名。全部替换是一步，撤销可以一起还原。'
  el.appendChild(replaceNote)

  let timer = 0
  input.oninput = () => {
    clearTimeout(timer)
    h.onInvalidate?.()
    timer = window.setTimeout(() => h.onQuery(input.value), 180)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return }
    if (e.key === 'Escape') h.onClose()
    // Enter 向后，Shift+Enter 向前。
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) h.onPrev()
      else h.onNext()
    }
    e.stopPropagation()
  }
  input.onkeydown = onKey
  replaceInput.onkeydown = onKey

  /** 结果行（用来高亮当前命中）。 */
  const rows: HTMLElement[] = []

  let hitCount = 0
  let current: HTMLElement | undefined

  function setCurrent(idx: number): void {
    current?.classList.remove('cur')
    current?.removeAttribute('aria-current')
    current = idx < hitCount ? rows[idx] : undefined
    if (current) {
      current.classList.add('cur')
      current.setAttribute('aria-current', 'true')
      current.scrollIntoView({ block: 'nearest' })
    }
    // 截断提示也占一行，但不计入命中数。
    count.textContent = current ? `${idx + 1}/${hitCount}` : hitCount ? String(hitCount) : ''
  }

  return {
    el,
    input,
    replaceInput,
    flags(): { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean } {
      return { caseSensitive, wholeWord, useRegex }
    },
    /** 显示面板并聚焦输入框。 */
    open(): void {
      el.hidden = false
      input.focus()
      input.select()
    },
    /** 填结果：每项是 {title, detail, onPick}。 */
    setResults(items: { title: string; detail: string; onPick: () => void }[], total: number): void {
      clearTimeout(timer)
      list.textContent = ''
      rows.length = 0
      hitCount = total
      for (const it of items) {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'panel-row'
        row.disabled = rows.length >= total
        const t = document.createElement('span')
        t.className = 'panel-row-title'
        t.textContent = it.title
        const d = document.createElement('span')
        d.className = 'panel-row-detail'
        d.textContent = it.detail
        row.appendChild(t)
        row.appendChild(d)
        row.onclick = it.onPick
        list.appendChild(row)
        rows.push(row)
      }
      setCurrent(-1)
    },
    /** 高亮当前命中（-1 = 无），并把计数改成"第几/共几"。 */
    setCurrent,
    close(): void {
      clearTimeout(timer)
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
  }
}
