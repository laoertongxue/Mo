import { projectVisible, sourceOffsetToDomExact, type InlineSpan } from './caret-project.ts'
import { deletionRange, stepCaret } from './editing.ts'

/** 只有投影与渲染逐字相同时才折叠语法。避免把字面方括号误认为链接。 */
export function inlineMap(src: string, rendered: string) {
  const marks: InlineSpan[] = []
  const p = projectVisible(src, marks)
  if (!marks.length || !p.text || p.text !== rendered) return null
  return { src, marks, ...p }
}

type InlineMap = NonNullable<ReturnType<typeof inlineMap>>

/** 两段在接缝处具有相同样式，合段时把闭合和重新打开的那一对标记一起移除。 */
export function joinInlineWidth(left: string, right: string) {
  const marker = /(\*+|_+|~+|=+)$/.exec(left)?.[0]
  if (!marker || marker.length > 3 || !right.startsWith(marker) || right[marker.length] === marker[0]) return 0
  const a: InlineSpan[] = [], b: InlineSpan[] = []
  const before = projectVisible(left, a).text + projectVisible(right, b).text
  if (!a.some(s => s.end === left.length && left.startsWith(marker, s.start)) ||
      !b.some(s => s.start === 0 && right.slice(s.end - marker.length, s.end) === marker)) return 0
  const joined = left.slice(0, -marker.length) + right.slice(marker.length)
  const marks: InlineSpan[] = []
  const at = left.length - marker.length
  return projectVisible(joined, marks).text === before && marks.some(s => s.start < at && at < s.end)
    ? marker.length : 0
}

export function inlineStep(p: InlineMap, at: number, dir: -1 | 1) {
  const pos = sourceOffsetToDomExact(p, at)
  const next = stepCaret(p.text, pos, dir)
  if (next === pos) return null
  return dir > 0 ? p.ends[next - 1] : p.starts[next]
}

/** 删除可见字符。完整删除样式文字时同时移除两端语法，部分删除时保留两端。 */
export function inlineDelete(p: InlineMap, from: number, to: number, dir: -1 | 1) {
  const a = sourceOffsetToDomExact(p, from)
  const b = sourceOffsetToDomExact(p, to)
  const { start, end } = deletionRange(p.text, a, b, dir)
  if (start === end) return null
  // 合并所有待删除区间。样式跨度可以嵌套，不能用正则扫描剩余星号。
  const cuts: { start: number; end: number }[] = []
  for (let i = start; i < end; i++) {
    const last = cuts.at(-1)
    if (last && last.end >= p.starts[i]) last.end = p.ends[i]
    else cuts.push({ start: p.starts[i], end: p.ends[i] })
  }
  for (const mark of p.marks) {
    if (start <= mark.first && end >= mark.last && mark.first < mark.last) cuts.push(mark)
  }
  cuts.sort((x,y) => x.start - y.start)
  const parts: string[] = []
  let offset = 0
  for (const cut of cuts) {
    if (offset < cut.start) parts.push(p.src.slice(offset, cut.start))
    offset = Math.max(offset, cut.end)
  }
  const text = p.text.slice(0, start) + p.text.slice(end)
  return { value: parts.join('') + p.src.slice(offset), at: cuts[0].start, text }
}
