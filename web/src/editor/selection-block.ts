import { BLOCK_COMMANDS, lineRanges, rewrite, splitHead, type BlockCommand } from '../paragraph.ts'
import { KIND } from '../virtual.ts'
import type { InlineResult } from '../inline-format.ts'

const targets = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'quote'] as const satisfies readonly BlockCommand[]
export type SelectionBlock = typeof targets[number]
export const selectionBlocks = targets.map(cmd => ({ ...BLOCK_COMMANDS.find(item => item.cmd === cmd)!, cmd }))

export function canChangeBlock(kind?: number): boolean {
  return kind === KIND.PARAGRAPH || kind === KIND.LIST || kind === KIND.QUOTE ||
    (kind !== undefined && kind >= KIND.H1 && kind <= KIND.H4)
}

/** 段落使用整块；列表只改选中的项。保留未选项、原始行尾和正文里的行内标记。 */
export function changeSelectionBlock(
  src: string, kind: number, a: number, b: number, cmd: SelectionBlock,
): InlineResult | null {
  if (!canChangeBlock(kind) || /^\s*\$\$[\s\S]*\$\$\s*$/.test(src)) return null
  const lo = Math.min(a, b), hi = Math.max(a, b)
  if ((kind === KIND.PARAGRAPH && cmd === 'p') || (kind === KIND.QUOTE && cmd === 'quote')) {
    return { start: 0, end: src.length, text: src, selStart: lo, selEnd: hi, selectionOnly: true }
  }
  const ranges = lineRanges(src)
  let first = 0, last = ranges.length - 1
  if (kind === KIND.LIST) {
    while (first < last && ranges[first].end < lo) first++
    while (last > first && ranges[last].start >= hi) last--
  }
  const start = ranges[first].start, end = ranges[last].end
  const lines = ranges.slice(first, last + 1).map(r => src.slice(r.start, r.end))
  if (kind >= KIND.H1 && kind <= KIND.H4) {
    // Setext 下划线和 ATX 行末的可选井号不是标题内容。
    if (lines.length > 1 && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines.at(-1)!)) lines.pop()
    else lines[0] = lines[0].replace(/[ \t]+#+[ \t]*$/, '')
  }
  const eol = src.includes('\r\n') ? '\r\n' : '\n'
  // 从列表中间转正文时，空行隔开前一项，避免被识别为它的续行。
  const gap = first > 0 && cmd === 'p' && ranges[first - 1].start !== ranges[first - 1].end ? eol : ''
  const next = rewrite(cmd, lines).split('\n')
  // 非 1 开头的有序列表不会打断普通段落，保留后续项的独立边界。
  const trailing = cmd === 'p' && last + 1 < ranges.length &&
    /^\s*\d+[.)][ \t]/.test(src.slice(ranges[last + 1].start, ranges[last + 1].end)) ? eol : ''
  const text = gap + next.join(eol) + trailing
  const map = (pos: number) => {
    let offset = start + gap.length
    for (let i = 0; i < next.length; i++) {
      const r = ranges[first + i]
      if (pos <= r.end || i === next.length - 1) {
        const from = splitHead(lines[i]).marker.length
        const to = splitHead(next[i]).marker.length
        return offset + Math.min(next[i].length, Math.max(0, pos - r.start - from) + to)
      }
      offset += next[i].length + eol.length
    }
    return start + text.length
  }
  return { start, end, text, selStart: map(lo), selEnd: map(hi), selectionOnly: text === src.slice(start, end) }
}
