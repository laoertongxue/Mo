import { afterGrapheme, caretBoundary, segmentProbe } from './caret-boundary.ts'
export { afterGrapheme }

/** 编辑层坐标用 UTF-16，移动时以用户看到的字素为单位。 */
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function stepCaret(text: string, at: number, direction: -1 | 1): number {
  const offset = Math.max(0, Math.min(text.length, at))
  const part = graphemes.segment(text).containing(segmentProbe(text, direction < 0 ? offset - 1 : offset))
  if (!part) return offset
  return direction < 0 ? part.index : part.index + part.segment.length
}

/** 选区碰到半个字素时包含整个字素。折叠点落在字素内部时，两种删除都只删该字素。 */
export function deletionRange(text: string, start: number, end: number, dir: -1 | 1) {
  const left = caretBoundary(text, start)
  if (start !== end || left !== start) return { start: left, end: afterGrapheme(text, end) }
  const other = stepCaret(text, start, dir)
  return { start: Math.min(other, start), end: Math.max(other, start) }
}

export function selectionBreak(shift: boolean, table: boolean, verbatim: boolean) {
  if (table) return '<br>'
  if (verbatim) return '\n'
  return shift ? '\\\n' : '\n\n'
}

/** 两个 emoji 可能共享低代理项，计算公共后缀时不能把它们拆开。 */
export function safeSuffixLength(text: string, suffix: number) {
  if (suffix <= 0) return 0
  const c = text.charCodeAt(text.length - suffix)
  return c >= 0xdc00 && c <= 0xdfff ? suffix - 1 : suffix
}

const words = new Intl.Segmenter('zh', { granularity: 'word' })

/** 双击以词为单位，三击只选正文，不把标题和块级结构标记包进去。 */
export function clickRange(src: string, at: number, clicks: number, start: number, end: number) {
  if (clicks < 2 || start >= end) return null
  if (clicks >= 3) return { start, end }
  const pos = Math.max(start, Math.min(end - 1, at))
  const word = words.segment(src).containing(segmentProbe(src, pos))
  if (!word) return null
  return { start: Math.max(start, word.index), end: Math.min(end, word.index + word.segment.length) }
}
