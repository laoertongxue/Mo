import { attribute, mapImages, referenceImage, setImageAttr } from './image-tools.ts'

export type ImageAlign = 'left' | 'center' | 'right'
export type ImageLayout = { source: string; token: string; width: string; align: ImageAlign }
export type ImageAction = { align: ImageAlign } | { width: number | null } | { slot: number | 'end' }

// 对齐注释紧贴图片，普通 Markdown 阅读器可忽略。默认左对齐不写任何附加标记。
export const imageNote = /^<!-- mo-image:(center|right) -->/

export function standaloneImage(src: string): ImageLayout | null {
  const source = src.replace(/[ \t\r\n]+$/, '')
  if (!source || /[\r\n]/.test(source)) return null
  const body = source.replace(/^[ \t]+/, '')
  const note = /<!-- mo-image:(center|right) -->$/.exec(body)
  const image = body.slice(0, note?.index)
  const width = image.startsWith('!') ? /[ \t]*\{width=\d+\}$/.exec(image)?.[0] ?? '' : ''
  const token = image.slice(0, image.length - width.length)
  if (width && /\{width=\d+\}$/.test(token)) return null
  if (!referenceImage(token)) {
    let exact = false
    mapImages(token, (match, info) => {
      exact = match === token && !!info.url
      return match
    })
    if (!exact) return null
  }
  return { source, token, width, align: note?.[1] === 'right' ? 'right' : note ? 'center' : 'left' }
}

export function imageSizeable({ token }: ImageLayout): boolean {
  // 作者自定的双向尺寸及 CSS 不可仅改 width，否则比例或预览与实际结果不一致。
  return token.startsWith('!') || (!attribute(token, 'height') && !attribute(token, 'style'))
}

type Plan = { start: number; end: number; text: string }

export function imageLayoutChange(
  raw: string, start: number, next: number | undefined, layout: ImageLayout, action: ImageAction,
): Plan | null {
  const { source, token, width } = layout
  const end = start + source.length
  if (!Number.isInteger(start) || start < 0 || !raw.startsWith(source, start) ||
      (next != null && (!Number.isInteger(next) || next <= end || next > raw.length)) ||
      (next != null && !raw.slice(end, next).includes('\n')) ||
      /[^ \t\r\n]/.test(raw.slice(end, next))) return null
  const at = start + source.indexOf(token)
  const after = at + token.length
  if ('align' in action) {
    const text = action.align === 'left' ? '' : '<!-- mo-image:' + action.align + ' -->'
    return { start: after + width.length, end, text }
  }
  if ('width' in action) {
    if (!imageSizeable(layout) || (action.width != null && !Number.isFinite(action.width))) return null
    const value = action.width == null ? null : String(Math.round(Math.min(1600, Math.max(32, action.width))))
    if (!token.startsWith('!')) return { start: at, end: after, text: setImageAttr(token, 'width', value) }
    const text = value ? (width.match(/^[ \t]*/)?.[0] ?? '') + '{width=' + value + '}' : ''
    return { start: after, end: after + width.length, text }
  }
  return moveImage(raw, start, next, action.slot === 'end' ? raw.length : action.slot)
}

// 只旋转图片与跨过的原文，不逐块拆装中间的列表、代码、缩进或链接定义。
// 落点是目标段的行首，文末用 raw.length。保留文末换行，不把下一段缩进带走。
function moveImage(raw: string, start: number, next: number | undefined, destination: number): Plan | null {
  if (!Number.isInteger(destination) || destination < 0 || destination > raw.length) return null
  const line = (pos: number) => pos ? raw.lastIndexOf('\n', pos - 1) + 1 : 0
  const first = line(start)
  const past = next == null ? raw.length : line(next)
  const slot = destination === raw.length ? destination : line(destination)
  if (/[^ \t]/.test(raw.slice(slot, destination))) return null
  if (slot >= first && slot <= past || /[^ \t]/.test(raw.slice(first, start))) return null
  const down = slot > past
  const lo = down ? first : slot
  const mid = down ? past : first
  const hi = down ? slot : past
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  // Rust 会将整笔插入统一成文档行尾。拒绝可能改写未选中文字的混合行尾。
  if (/\r(?!\n)/.test(raw.slice(lo, hi)) || (eol === '\r\n' && /(?<!\r)\n/.test(raw.slice(lo, hi)))) return null
  // 反向扫描最后一组空行，避免长段中的连续空行触发正则反复回溯。
  const gap = (s: string) => {
    let i = s.length
    while (i && /[ \t\r\n]/.test(s[i - 1])) i--
    const at = s.indexOf(eol, i)
    return at === -1 ? '' : s.slice(at)
  }
  const left = raw.slice(lo, mid)
  const right = raw.slice(mid, hi)
  const between = gap(left)
  const tail = gap(right)
  if (!between || between === left || tail === right) return null
  const blank = (s: string) => /\n[ \t]*\r?\n/.test(s)
  const prefix = lo && /[^ \t\r\n]/.test(raw.slice(line(lo - eol.length), lo)) ? eol : ''
  const suffix = hi < raw.length && !blank(tail) ? eol : ''
  const separator = blank(between) ? between : between + eol
  return { start: lo, end: hi - tail.length, text: prefix + right.slice(0, right.length - tail.length) +
    separator + left.slice(0, left.length - between.length) + suffix }
}
