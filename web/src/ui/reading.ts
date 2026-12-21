import type { ReadingPopoverHandlers } from '../settings/types'

/** 当前文档的阅读排版浮层：和应用设置彻底分开。 */
export function createReadingPopover(h: ReadingPopoverHandlers) {
  const el = document.createElement('div')
  el.id = 'reading-popover'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', '阅读设置')

  const box = document.createElement('div')
  box.className = 'reading-popover-box'
  const head = document.createElement('div')
  head.className = 'reading-popover-head'
  const headText = document.createElement('div')
  const kicker = document.createElement('span')
  kicker.className = 'reading-kicker'
  kicker.textContent = '当前文档'
  const name = document.createElement('strong')
  name.className = 'reading-doc-name'
  headText.appendChild(kicker)
  headText.appendChild(name)
  const pin = document.createElement('button')
  pin.type = 'button'
  pin.className = 'reading-pin'
  pin.onclick = () => {
    docked = h.onToggleDock()
    paintDock()
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'settings-page-close'
  close.textContent = '×'
  close.title = '关闭阅读设置'
  close.setAttribute('aria-label', '关闭阅读设置')
  close.onclick = () => h.onClose()
  const headActions = document.createElement('span')
  headActions.className = 'reading-head-actions'
  headActions.appendChild(pin)
  headActions.appendChild(close)
  head.appendChild(headText)
  head.appendChild(headActions)

  const body = document.createElement('div')
  body.className = 'reading-popover-body'
  const g = document.createElement('div')
  g.className = 'reading-group'
  const fontLabel = document.createElement('div')
  fontLabel.className = 'reading-group-label'
  fontLabel.textContent = '正文字号'
  const fontSeg = document.createElement('div')
  fontSeg.className = 'reading-font-seg'
  fontSeg.setAttribute('role', 'group')
  fontSeg.setAttribute('aria-label', '正文字号')
  const buttons: { value: number; el: HTMLButtonElement }[] = []
  for (const [value, label] of [
    [15, '小'],
    [16.5, '标准'],
    [18, '大'],
    [20, '特大'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.setAttribute('aria-pressed', 'false')
    b.onclick = () => {
      reading = { ...reading, fontSize: value }
      paint()
      h.onChange({ ...reading })
    }
    fontSeg.appendChild(b)
    buttons.push({ value, el: b })
  }
  g.appendChild(fontLabel)
  g.appendChild(fontSeg)
  body.appendChild(g)

  const widthRow = document.createElement('label')
  widthRow.className = 'reading-row'
  const widthText = document.createElement('span')
  widthText.textContent = '版心宽度'
  const widthSel = document.createElement('select')
  for (const w of [680, 744, 820]) {
    const o = document.createElement('option')
    o.value = String(w)
    o.textContent = `${w}px`
    widthSel.appendChild(o)
  }
  widthSel.onchange = () => {
    reading = { ...reading, colWidth: Number(widthSel.value) }
    paint()
    h.onChange({ ...reading })
  }
  widthRow.appendChild(widthText)
  widthRow.appendChild(widthSel)
  body.appendChild(widthRow)

  const faceRow = document.createElement('label')
  faceRow.className = 'reading-row'
  const faceText = document.createElement('span')
  faceText.textContent = '正文字体'
  const fontFace = document.createElement('select')
  for (const [value, label] of [
    ['', '默认'],
    ['Songti SC, SimSun, serif', '宋体'],
    ['Georgia, "Iowan Old Style", serif', 'Georgia'],
    ['Palatino, "Palatino Linotype", serif', '帕拉提诺'],
    ['ui-sans-serif, sans-serif', '黑体'],
  ] as const) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    fontFace.appendChild(o)
  }
  fontFace.onchange = () => {
    reading = { ...reading, fontFamily: fontFace.value }
    paint()
    h.onChange({ ...reading })
  }
  faceRow.appendChild(faceText)
  faceRow.appendChild(fontFace)
  body.appendChild(faceRow)

  const lhRow = document.createElement('label')
  lhRow.className = 'reading-row'
  const lhText = document.createElement('span')
  lhText.textContent = '行距'
  const lh = document.createElement('input')
  lh.type = 'range'
  lh.min = '1.4'
  lh.max = '2.2'
  lh.step = '0.1'
  let lhTimer = 0
  lh.oninput = () => {
    clearTimeout(lhTimer)
    lhTimer = window.setTimeout(() => {
      reading = { ...reading, lineHeight: Number(lh.value) }
      paint()
      h.onChange({ ...reading })
    }, 80)
  }
  lhRow.appendChild(lhText)
  lhRow.appendChild(lh)
  body.appendChild(lhRow)

  const gapRow = document.createElement('label')
  gapRow.className = 'reading-row'
  const gapText = document.createElement('span')
  gapText.textContent = '段间距'
  const gap = document.createElement('input')
  gap.type = 'range'
  gap.min = '8'
  gap.max = '36'
  gap.step = '2'
  let gapTimer = 0
  gap.oninput = () => {
    clearTimeout(gapTimer)
    gapTimer = window.setTimeout(() => {
      reading = { ...reading, paraGap: Number(gap.value) }
      paint()
      h.onChange({ ...reading })
    }, 80)
  }
  gapRow.appendChild(gapText)
  gapRow.appendChild(gap)
  body.appendChild(gapRow)

  const preview = document.createElement('div')
  preview.className = 'reading-preview'
  const previewLabel = document.createElement('span')
  previewLabel.className = 'reading-preview-label'
  previewLabel.textContent = '排版预览'
  const previewText = document.createElement('p')
  previewText.className = 'reading-preview-text'
  previewText.textContent = '正文示例：一行字，两行字，看看当前字号和版心的阅读节奏。'
  const previewMeta = document.createElement('span')
  previewMeta.className = 'reading-preview-meta'
  preview.appendChild(previewLabel)
  preview.appendChild(previewText)
  preview.appendChild(previewMeta)
  body.appendChild(preview)

  const foot = document.createElement('div')
  foot.className = 'reading-popover-foot'
  const note = document.createElement('span')
  note.textContent = '只影响当前文档；切换文件各自恢复'
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.className = 'settings-reset'
  reset.textContent = '恢复默认'
  reset.onclick = () => {
    reading = { ...h.getDefaults() }
    paint()
    h.onReset()
  }
  foot.appendChild(note)
  foot.appendChild(reset)
  box.appendChild(head)
  box.appendChild(body)
  box.appendChild(foot)
  el.appendChild(box)

  let reading = h.getReading()
  let docked = h.isDocked()

  function paintDock(): void {
    pin.textContent = docked ? '浮动' : '停靠'
    pin.title = docked ? '改为浮动面板' : '停靠到编辑区右侧'
    pin.setAttribute('aria-pressed', docked ? 'true' : 'false')
  }

  function paint(): void {
    docked = h.isDocked()
    paintDock()
    for (const b of buttons) {
      const on = b.value === reading.fontSize
      b.el.classList.toggle('on', on)
      b.el.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    widthSel.value = String(reading.colWidth)
    fontFace.value = reading.fontFamily || ''
    lh.value = String(reading.lineHeight || 1.8)
    gap.value = String(reading.paraGap || 18)
    previewText.style.fontSize = `${reading.fontSize}px`
    if (reading.fontFamily) previewText.style.fontFamily = reading.fontFamily
    const scale = reading.colWidth === 680 ? 82 : reading.colWidth === 744 ? 90 : 100
    previewText.style.width = `${scale}%`
    previewMeta.textContent = `${reading.fontSize}px · 版心 ${reading.colWidth}px`
  }

  return {
    el,
    show(): void {
      reading = { ...h.getReading() }
      name.textContent = h.getLabel()
      paint()
      el.hidden = false
    },
    refresh(): void {
      if (el.hidden) return
      reading = { ...h.getReading() }
      name.textContent = h.getLabel()
      paint()
    },
    close(): void {
      el.hidden = true
    },
    get visible(): boolean {
      return !el.hidden
    },
  }
}
