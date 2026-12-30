/**
 * macOS WebKit 连续重绘同段彩色字形时会反复分配位图。只在表情密集的正文复用
 * 本机字体栅格，透明的原始文字仍决定断行、字素边界、选区和输入位置。
 */
const colors = /\p{Emoji_Presentation}|\uFE0F/u
const cluster = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const tiles = new Map<string, string>()
let canvas: HTMLCanvasElement | undefined
let sheet: CSSStyleSheet | undefined

/** 这些字形只在当前编辑视图有用，不让被切走的文稿占满整个会话的字形额度。 */
export function releaseColorGlyphs() {
  if (sheet) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet)
    sheet = undefined
  }
  if (canvas) canvas.width = canvas.height = 0
  canvas = undefined
  tiles.clear()
}

function glyphStyle(text: string) {
  const known = tiles.get(text)
  if (known) return known
  if (tiles.size >= 96 || text.length > 48) return
  if (!('adoptedStyleSheets' in document)) return
  if (!sheet) {
    sheet = new CSSStyleSheet()
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  }
  canvas ??= document.createElement('canvas')
  canvas.width = canvas.height = 96
  const context = canvas.getContext('2d')
  if (!context) return
  context.font = '82px "Apple Color Emoji"'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(text, 48, 48)
  const url = canvas.toDataURL()
  if (!url.startsWith('data:image/png')) return
  const name = 'mo-glyph-' + tiles.size
  // 每个字形只生成一条规则。避免在每个 span 上展开相同的 data URL。
  sheet.insertRule('#content .md-color-glyph.' + name + '{background-image:url("' + url + '")}')
  tiles.set(text, name)
  return name
}

function glyphNode(text: string, name: string) {
  const span = document.createElement('span')
  span.className = 'md-color-glyph ' + name
  const original = document.createElement('span')
  original.textContent = text
  span.append(original)
  return span
}

// 纯文字连续追加时使用同一个文本节点。含格式段落反复绘制彩色字体时，
// WebKit 可能为每个字形反复创建共享位图，改为复用每个字素的单张图。
const paragraph = /^<p data-src="0:(\d+)">([^\n]*)<\/p>\n?$/
const structured = /[<>&\[\]=$\u200d\uFE0E\uFE0F\p{Mark}\p{Emoji_Modifier}\p{Regional_Indicator}]/u

export function appendGlyphText(el: HTMLElement, previous: string | undefined, html: string): boolean {
  if (!previous || html.length > 8192) return false
  const p = el.firstElementChild
  if (!p || p.tagName !== 'P' || p.classList.contains('md-inline-reveal') ||
      p.querySelector('mark, button, a, input, .md-inline-reveal, [data-math-style]')) return false
  const before = paragraph.exec(previous)
  const after = paragraph.exec(html)
  if (!before || !after || p.getAttribute('data-src') !== '0:' + before[1]) return false
  const old = before[2], next = after[2]
  const delta = next.length - old.length
  if (!delta || Math.abs(delta) > 8 || Number(after[1]) - Number(before[1]) !== delta) return false
  const shorter = delta < 0 ? next : old
  const longer = delta < 0 ? old : next
  if (!longer.startsWith(shorter) || /[\\\u200d]$/.test(shorter)) return false
  const change = longer.slice(shorter.length)
  // 标签、转义、链接、公式、高亮和不完整字素始终走正式渲染。
  if (structured.test(change) || /[\uD800-\uDFFF]/u.test(change)) return false
  const node = p.lastChild
  const text = node?.nodeType === 3 ? node as Text : null
  if (delta < 0) {
    if (text?.data.endsWith(change)) {
      text.deleteData(text.length + delta, -delta)
      if (!text.length) text.remove()
    } else if (node instanceof HTMLElement && node.classList.contains('md-color-glyph') && node.textContent === change) {
      node.remove()
    } else return false
  } else if (old.includes('<') && colors.test(change) && el.ownerDocument?.documentElement.classList.contains('md-webkit')) {
    if (Array.from(change).length !== 1) return false
    const name = glyphStyle(change)
    if (!name) return false
    p.append(glyphNode(change,name))
  } else if (text) {
    text.appendData(change)
  } else {
    p.append(change)
  }
  p.setAttribute('data-src','0:' + after[1])
  return true
}

/** 只处理已渲染的段落文字，不改标签、网址、Markdown 源文、公式、代码或导出台。 */
export function reuseColorGlyphs(el: HTMLElement, html: string) {
  if (!/<(?:strong|em|del)\b/.test(html) || !colors.test(html) || !el.ownerDocument?.documentElement.classList.contains('md-webkit')) return
  const p = el.firstElementChild
  if (p?.tagName !== 'P' || p.nextElementSibling || p.querySelector('code, svg, img, [data-math-style]') ||
      /\[\[|==|\$/.test(p.textContent ?? '')) return
  const nodes: Text[] = []
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (text.parentElement === p && colors.test(text.data)) nodes.push(text)
  }
  let count = 0
  for (const node of nodes) {
    for (const _ of node.data.matchAll(/\p{Emoji_Presentation}|\uFE0F/gu)) {
      if (++count > 512) return
    }
  }
  for (const node of nodes) {
    const fragment = document.createDocumentFragment()
    let from = 0
    for (const { segment, index } of cluster.segment(node.data)) {
      if (!colors.test(segment) || segment.includes('\uFE0E')) continue
      const name = glyphStyle(segment)
      if (!name) continue
      if (index > from) fragment.append(node.data.slice(from, index))
      fragment.append(glyphNode(segment, name))
      from = index + segment.length
    }
    if (!from) continue
    if (from < node.data.length) fragment.append(node.data.slice(from))
    node.replaceWith(fragment)
  }
}

/** 复制富文本时去掉编辑视图的绘制辅助节点，只交付原始 Unicode。 */
export function copyMarkup(el: HTMLElement): string {
  if (!el.querySelector('.md-color-glyph')) return el.innerHTML
  const copy = el.cloneNode(true) as HTMLElement
  for (const glyph of copy.querySelectorAll('.md-color-glyph')) glyph.replaceWith(glyph.textContent ?? '')
  return copy.innerHTML
}
