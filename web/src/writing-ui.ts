import { splitRatio } from './writing'
import { shortcutLabel } from './shortcuts'
import type { InlineCommand } from './inline-format'
import type { SelectionBlock } from './editor/selection-block'

export function installSplit(source: HTMLTextAreaElement, scroller: HTMLElement) {
  const pane = source.parentElement!
  const handle = document.createElement('div')
  handle.id = 'writing-divider'
  handle.tabIndex = 0
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-valuemin', '28')
  handle.setAttribute('aria-valuemax', '72')
  handle.setAttribute('aria-label', '源码栏宽度')
  handle.title = '拖动调整分栏 · 双击恢复等宽'
  pane.append(handle)
  let ratio = 50
  try {
    ratio = Number(localStorage.getItem('mo.split') || 50)
  } catch {
    /* 无持久化 */
  }
  function resize(n: number, save = false) {
    ratio = splitRatio(n)
    pane.style.setProperty('--source-share', ratio + '%')
    handle.setAttribute('aria-valuenow', String(ratio))
    if (save)
      try {
        localStorage.setItem('mo.split', String(ratio))
      } catch {
        /* 会话内生效 */
      }
  }
  resize(ratio)
  handle.onpointerdown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('moving')
  }
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return
    const box = pane.getBoundingClientRect()
    resize(((e.clientX - box.left) / box.width) * 100)
  }
  handle.onlostpointercapture = () => {
    handle.classList.remove('moving')
    resize(ratio, true)
  }
  handle.ondblclick = () => resize(50, true)
  handle.onkeydown = (e) => {
    const value = (
      { ArrowLeft: ratio - 2, ArrowRight: ratio + 2, Home: 28, End: 72, Enter: 50 } as Record<string, number>
    )[e.key]
    if (value == null) return
    e.preventDefault()
    resize(value, true)
  }
  // 只响应用户正在操作的一栏，避免两边的 scroll 事件相互回写。
  let driver: HTMLElement | null = null
  for (const [a, b] of [
    [source, scroller],
    [scroller, source],
  ]) {
    for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
      a.addEventListener(
        event,
        () => {
          driver = a
        },
        { passive: true },
      )
    }
    a.addEventListener(
      'scroll',
      () => {
        if (document.documentElement.dataset.view !== 'split' || driver !== a) return
        const range = a.scrollHeight - a.clientHeight
        if (range > 0) b.scrollTop = (a.scrollTop / range) * (b.scrollHeight - b.clientHeight)
      },
      { passive: true },
    )
  }
}

export function selectionBar(
  items: { cmd: InlineCommand; label: string; accel?: string }[],
  blocks: { cmd: SelectionBlock; label: string; accel?: string }[],
  run: (cmd: InlineCommand | 'card' | { block: SelectionBlock }) => void,
  reposition: () => void,
) {
  const bar = document.createElement('div')
  bar.className = 'writing-tools'
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', '选区操作')
  bar.hidden = true
  const labels = {
    bold: 'B',
    italic: 'I',
    strike: 'S',
    highlight: '高亮',
    'inline-code': '‹/›',
    link: '链接',
    'clear-format': '清除',
    card: '摘录卡',
  }
  function button(action: string, text: string, label: string, accel?: string) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.action = action
    btn.title = label + (accel ? ' · ' + shortcutLabel(accel) : '')
    btn.setAttribute('aria-label', label)
    btn.textContent = text
    bar.append(btn)
    return btn
  }
  // 两组共用同一个锚点，不弹出会盖住选区或接管焦点的原生下拉框。
  const toggle = button('block', '段落 ›', '转换块类型')
  const inline = items.map(({ cmd, label, accel }) => {
    const btn = button(cmd, labels[cmd], label, accel)
    btn.onclick = () => run(cmd)
    return btn
  })
  const card = button('card', labels.card, '导出选中内容为摘录卡')
  card.onclick = () => run('card')
  inline.push(card)
  const choices = blocks.map(({ cmd, label, accel }) => {
    const btn = button(cmd, cmd.startsWith('h') ? cmd.toUpperCase() : label, label, accel)
    btn.onclick = () => run({ block: cmd })
    return btn
  })
  function showBlocks(open: boolean) {
    toggle.textContent = open ? '‹ 返回' : '段落 ›'
    toggle.setAttribute('aria-label', open ? '返回文字格式' : '转换块类型')
    toggle.title = open ? '返回文字格式' : '转换块类型'
    toggle.setAttribute('aria-expanded', String(open))
    for (const b of inline) b.hidden = open
    for (const b of choices) b.hidden = !open
  }
  showBlocks(false)
  toggle.onclick = () => {
    showBlocks(!card.hidden)
    reposition()
  }
  bar.onmousedown = (e) => e.preventDefault()
  document.body.append(bar)
  return Object.assign(bar, { showBlocks })
}

export function showWritingPreview(title: string, view: HTMLElement, save?: () => Promise<void>) {
  if (view instanceof HTMLIFrameElement && /[，。！？；：、]<\/a>/.test(view.srcdoc)) {
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html')
    const article = doc.querySelector('.md-export-stage')
    if (article && separateLinkPunctuation(article)) view.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML
  }
  const dialog = document.createElement('dialog')
  dialog.className = 'writing-preview'
  dialog.setAttribute('aria-label', title)
  const header = document.createElement('header')
  const name = document.createElement('strong')
  name.textContent = title
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  close.onclick = () => dialog.close()
  header.append(name)
  if (view instanceof HTMLIFrameElement) {
    name.textContent = '手机预览'
    const width = document.createElement('select')
    width.setAttribute('aria-label', '手机预览宽度')
    for (const size of [320, 375, 390, 430]) {
      const option = document.createElement('option')
      option.value = String(size)
      option.textContent = size + ' px'
      width.append(option)
    }
    width.value = '375'
    width.onchange = () => {
      view.style.width = width.value + 'px'
      dialog.setAttribute('aria-label', '手机预览 · ' + width.value + ' px')
    }
    header.append(width)
  }
  header.append(close)
  if (save) {
    const action = document.createElement('button')
    action.type = 'button'
    action.textContent = '保存 PNG'
    action.onclick = async () => {
      action.disabled = true
      try {
        await save()
      } finally {
        action.disabled = false
      }
    }
    header.append(action)
  }
  dialog.append(header, view)
  dialog.onclose = () => dialog.remove()
  dialog.onkeydown = (e) => e.stopPropagation()
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close()
  }
  document.body.append(dialog)
  dialog.showModal()
}

export function quoteCanvas(text: string, title: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const c = canvas.getContext('2d')!
  const font = '500 23px "Songti SC", "Noto Serif CJK SC", serif'
  c.font = font
  const lines: string[] = []
  let line = ''
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (ch === '\n' || c.measureText(line + ch).width > 352) {
      lines.push(line)
      line = ''
    }
    if (ch !== '\n') line += ch
    if (lines.length > 32) throw Error('摘录较长，请选取更短的段落')
  }
  lines.push(line)
  const h = Math.max(360, 192 + lines.length * 39)
  canvas.width = 880
  canvas.height = h * 2
  c.scale(2, 2)
  c.fillStyle = '#f8f5eb'
  c.fillRect(0, 0, 440, h)
  c.fillStyle = '#34705d'
  c.font = 'bold 74px Georgia, serif'
  c.fillText('“', 40, 90)
  c.fillStyle = '#1e302a'
  c.font = font
  lines.forEach((l, i) => c.fillText(l, 44, 118 + i * 39))
  c.fillStyle = '#34705d'
  c.fillRect(44, h - 62, 28, 2)
  c.font = '14px sans-serif'
  c.fillText(title, 44, h - 31, 352)
  return canvas
}

// comrak 自动链接会吞掉句末中文标点。裸链的源码长度等于显示文字长度，
// 而 [文字](地址)、引用链接和 <地址> 还包含定界符。只改导出副本。
function separateLinkPunctuation(article: Element) {
  let changed = false
  for (const a of article.querySelectorAll('a[data-src][href]')) {
    const label = a.textContent ?? ''
    const suffix = /[，。！？；：、]+$/.exec(label)?.[0]
    if (!suffix || a.childElementCount || !/^(?:https?:\/\/|www\.)/i.test(label)) continue
    const [start, end] = a.getAttribute('data-src')!.split(':').map(Number)
    if (end - start !== label.length) continue
    const href = a.getAttribute('href')!
    const url = /^www\./i.test(label) ? 'http://' + label : label
    const tail = href.endsWith(suffix) ? suffix : encodeURIComponent(suffix)
    if (!href.endsWith(tail)) continue
    try {
      if (decodeURI(href) !== decodeURI(url)) continue
    } catch {
      continue
    }
    a.setAttribute('href', href.slice(0, -tail.length))
    a.setAttribute('data-src', start + ':' + (end - suffix.length))
    a.textContent = label.slice(0, -suffix.length)
    a.after(suffix)
    changed = true
  }
  return changed
}

/** 只处理已清洗的导出副本。公众号的外部链接合并成文末编号列表。 */
export function publicationHtml(html: string, footnotes: boolean) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const article = doc.querySelector<HTMLElement>('.md-export-stage')
  if (!article) throw Error('没有找到可复制的正文')
  article.removeAttribute('id')
  article.style.cssText = 'font-size:16px;line-height:1.85;color:#252925;overflow-wrap:anywhere'
  article.querySelectorAll('.pdf-head').forEach((n) => n.remove())
  separateLinkPunctuation(article)
  const urls = new Map<string, number>()
  for (const a of article.querySelectorAll('a')) {
    const href = a.getAttribute('href') || ''
    if (!/^https?:\/\//i.test(href)) {
      a.removeAttribute('href')
      continue
    }
    a.style.color = '#277459'
    if (!footnotes) continue
    if (!urls.has(href)) urls.set(href, urls.size + 1)
    const sup = doc.createElement('sup')
    sup.textContent = '[' + urls.get(href) + ']'
    a.replaceWith(...a.childNodes, sup)
  }
  if (urls.size) {
    const title = doc.createElement('h3')
    title.textContent = '参考链接'
    article.append(title)
    for (const [url, i] of urls) {
      const p = doc.createElement('p')
      p.textContent = '[' + i + '] ' + url
      article.append(p)
    }
  }
  for (const el of article.querySelectorAll<HTMLElement>('.blk'))
    el.style.cssText = 'display:block;margin:0 0 1em'
  for (const el of article.querySelectorAll<HTMLElement>('img,svg,table')) el.style.maxWidth = '100%'
  for (const el of article.querySelectorAll('blockquote'))
    el.style.cssText = 'margin:16px 0;padding:8px 16px;border-left:3px solid #428471;background:#f4f8f6'
  for (const el of article.querySelectorAll('pre'))
    el.style.cssText = 'padding:14px;white-space:pre-wrap;background:#f4f6f5;font-size:14px'
  return article.outerHTML
}

function publicationText(plain: HTMLElement) {
  // 渲染器在 <br>、</p> 等之后通常已有换行，避免粘贴时多出空行。
  for (const el of plain.querySelectorAll('br,p,h1,h2,h3,h4,li,pre,blockquote')) {
    if (el.nextSibling?.nodeType === 3 && el.nextSibling.textContent?.startsWith('\n')) continue
    el.after('\n')
  }
  return plain.textContent ?? ''
}

export function addPublicationActions(frame: HTMLIFrameElement, html: string, markdown: string, current = () => true) {
  const panel = document.createElement('div')
  panel.className = 'writing-publish'
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  status.textContent = '复制全文到'
  panel.append(status)
  for (const label of ['公众号', '知乎', '掘金']) {
    const button = document.createElement('button')
    button.textContent = label
    button.title =
      label === '掘金'
        ? '复制 Markdown 源码'
        : label === '公众号'
          ? '复制富文本，外链转为文末注释'
          : '复制保留链接的富文本'
    button.onclick = async () => {
      if (!current()) {
        status.textContent = '正文已变，请重新预览'
        return
      }
      try {
        if (label === '掘金') await navigator.clipboard.writeText(markdown)
        else {
          const body = publicationHtml(html, label === '公众号')
          const plain = new DOMParser().parseFromString(body, 'text/html').body
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([body], { type: 'text/html' }),
              'text/plain': new Blob([publicationText(plain)], { type: 'text/plain' }),
            }),
          ])
        }
        status.textContent = '已复制 · ' + label
      } catch {
        status.textContent = '复制失败，请检查剪贴板权限'
      }
    }
    panel.append(button)
  }
  frame.after(panel)
}
