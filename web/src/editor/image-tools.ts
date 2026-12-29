export function escapeImageAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;')
}

function decode(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#124;/g, '|').replace(/&amp;/g, '&')
}

// 逐个跳过完整属性，避免把图注里的 src=、width= 当作属性。
export function attribute(tag: string, name: string) {
  for (const m of tag.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    if (m[1].toLowerCase() === name) return { start: m.index, end: m.index + m[0].length, value: m[2] ?? m[3] ?? m[4], raw: m[0] }
  }
}

export function setImageAttr(tag: string, name: string, value: string | null): string {
  const attr = attribute(tag, name)
  const text = value == null ? '' : ` ${name}="${escapeImageAttr(value)}"`
  return attr ? tag.slice(0, attr.start) + text + tag.slice(attr.end) : tag.slice(0, 4) + text + tag.slice(4)
}

type ImageInfo = { url: string; alt?: string; title?: string; width?: number; pathStart?: number; pathEnd?: number }

// 路径与可选标题分开捕获，保留原有空白、尖括号及宽度后缀。
export function mapImages(src: string, edit: (token: string, info: ImageInfo) => string): string {
  const tokens = /(`+)[^`\n]*\1|<!--[\s\S]*?-->|!\[((?:\\.|[^\\\]\n])*)\]\(\s*(?:<([^>\n]*)>|((?:\\.|[^\\()\s]|\([^()\n]*\))+))(?:[ \t]+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|\(([^()]*)\)))?\s*\)(?:\{width=(\d+)\})?|<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi
  return src.replace(tokens, (token, code, alt, angle, bare, double, single, paren, width, offset) => {
    if (code || token.startsWith('<!--')) return token
    let i = offset
    while (src[i - 1] === '\\') i--
    if ((offset - i) % 2) return token
    if (alt == null) {
      const path = attribute(token, 'src')
      if (!path) return token
      return edit(token, { url: decode(path.value), width: Number(attribute(token, 'width')?.value) })
    }
    const path = angle ?? bare
    const pathStart = token.indexOf(path, alt.length + 4 + (angle == null ? 0 : 1))
    const unescape = (s: string) => decode(s.replace(/\\([\\[\]()"'|])/g, '$1'))
    const title = double ?? single ?? paren
    return edit(token, { url: unescape(path), alt: unescape(alt), title: title == null ? undefined : unescape(title),
      width: Number(width), pathStart, pathEnd: pathStart + path.length })
  })
}

// 渲染后的 src 和源文稿可能分别是编码及未编码的同一路径。
// 只用于匹配，避免改写原始链接或误选同段的另一张图。
export function imageKey(url: string): string {
  if (!url.includes('%') || /^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(url)) return url
  try {
    const decoded = decodeURIComponent(url.replace(/%(?![0-9a-f]{2})/gi, '%25'))
    const parts = url.split(/[\\/]/)
    if (/%(?:2f|5c|3a|00)/i.test(url) || decoded.split(/[\\/]/).some((part, i) => parts[i] !== part && (part === '.' || part === '..'))) return url
    return decoded
  } catch {
    return url
  }
}

// 行内和 HTML 图可按路径在 mapImages 中定位。引用图的路径在别处定义，只能按渲染区间定位。
export type ImageOccurrence = number | { start: number; token: string }

export function referenceImage(token: string) {
  return /^!\[((?:\\.|[^\]\\\n])*)\](?:\[((?:\\.|[^\]\\\n])*)\])?([ \t]*\{width=\d+\})?$/.exec(token)
}

export function editImage(src: string, url: string, occurrence: ImageOccurrence, edit: (image: string) => string): string {
  if (typeof occurrence !== 'number') {
    const { start, token } = occurrence
    if (start < 0 || !referenceImage(token) || !src.startsWith(token, start)) return src
    return src.slice(0, start) + edit(token) + src.slice(start + token.length)
  }
  const key = imageKey(url)
  let remaining = occurrence
  return mapImages(src, (token, info) => imageKey(info.url) === key && remaining-- === 0 ? edit(token) : token)
}

export function changeImagePath(token: string, path: string): string {
  const ref = referenceImage(token)
  if (ref) {
    const encoded = path.replace(/[()\s<>"|]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
    return '![' + ref[1] + '](' + encoded + ')' + (ref[3] ?? '')
  }
  return mapImages(token, (image, { pathStart, pathEnd }) => {
    if (pathStart == null) {
      const attr = attribute(image, 'src')!
      const quote = /=[\s]*(['"])/.exec(attr.raw)?.[1]
      if (!quote) return setImageAttr(image, 'src', path)
      const start = attr.end - attr.value.length - 1
      return image.slice(0, start) + escapeImageAttr(path) + image.slice(attr.end - 1)
    }
    const encoded = path.replace(/[()\s<>"|]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
    return image.slice(0, pathStart) + encoded + image.slice(pathEnd)
  })
}

export function resetImageWidth(token: string): string {
  return token.startsWith('!') ? token.replace(/\{width=\d+\}$/, '') : setImageAttr(token, 'width', null)
}
