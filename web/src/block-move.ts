import { afterGrapheme } from './caret-boundary.ts'
import { clampCaretOffset, visualStartOffset } from './caret-entry.ts'

/** 使用相邻块真实行首，避免把缩进从该段拆到上一段。仅改动被移动区间。 */
export function planBlockMove(
  text: string, starts: number[], from: number, to: number,
  caret?: { kind: number; raw: number | null },
): { start: number; end: number; text: string; moveCaret?: { before: number; after: number } } | null {
  const n = starts.length
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n || from === to) return null
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const lines: number[] = []
  for (let i = lo; i <= Math.min(hi + 1, n - 1); i++) {
    const pos = starts[i]!
    if (!Number.isSafeInteger(pos) || pos < 0 || pos >= text.length) return null
    const start = pos ? text.lastIndexOf('\n', pos - 1) + 1 : 0
    if ((lines.length && start <= lines[lines.length - 1]) || /[^ \t]/.test(text.slice(start, pos))) return null
    lines.push(start)
  }
  if (hi === n - 1) lines.push(text.length)
  const start = lines[0], end = lines.at(-1)!
  const slice = text.slice(start, end)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  if (/\r(?!\n)/.test(slice) || (eol === '\r\n' && /(?<!\r)\n/.test(slice))) return null
  const bodies: string[] = []
  const gaps: string[] = []
  for (let i = 0; i + 1 < lines.length; i++) {
    const part = text.slice(lines[i], lines[i + 1])
    const contentEnd = part.trimEnd().length
    if (!contentEnd) return null
    const lineEnd = part.indexOf(eol, contentEnd)
    const body = lineEnd < 0 ? part : part.slice(0, lineEnd)
    const separator = part.slice(body.length)
    // 标题、引用和围栏原先可能只有单换行。换成普通段后也必须保持段界。
    const needsGap = lines[i + 1] < text.length && !/\n[ \t]*\r?\n/.test(separator)
    bodies.push(body)
    gaps.push(needsGap ? separator + eol : separator)
  }
  const [moved] = bodies.splice(from - lo, 1)
  bodies.splice(to - lo, 0, moved)
  const prefix = lo > 0 && !/\n[ \t]*\r?\n$/.test(text.slice(0, start)) ? eol : ''
  const parts = bodies.map((body, i) => body + gaps[i])
  const plan = { start, end, text: prefix + parts.join('') }
  if (!caret) return plan

  // 以替换区间为原点，按实际拼接长度算两侧落点。重复段落不能靠搜索正文定位。
  const indent = starts[from] - lines[from - lo]
  const src = moved.slice(indent)
  const first = visualStartOffset(src, caret.kind)
  const raw = clampCaretOffset(src, caret.kind, Math.trunc(caret.raw ?? first))
  const offset = indent + afterGrapheme(src, Math.max(first, raw))
  let before = lines[from - lo] - start + offset
  let after = prefix.length + offset
  for (let i = 0; i < to - lo; i++) after += parts[i].length
  // 段末反斜杠硬换行属于 editing_source。移到无尾换行的文末时只能停在反斜杠后。
  if (caret.kind === 0 && caret.raw === src.length + eol.length && /(?:^|[^\\])(?:\\\\)*\\$/.test(src)) {
    if (text.startsWith(eol, start + before)) before += eol.length
    if (plan.text.startsWith(eol, after)) after += eol.length
  }
  return { ...plan, moveCaret: { before, after } }
}

/** 插入线在原顺序中的槽位。向下移动时先扣除被拿走的那一段。 */
export function blockDropIndex(from: number, slot: number, count: number) {
  if (!Number.isInteger(slot) || slot < 0 || slot > count || from < 0 || from >= count) return null
  const to = slot > from ? slot - 1 : slot
  return to === from ? null : to
}
