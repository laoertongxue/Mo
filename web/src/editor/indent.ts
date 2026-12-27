import { listPrefix } from '../list-enter.ts'
import { indentList } from '../markup-edit.ts'

/** textarea 使用 LF 和 UTF-16。终点恰在下一行首时不改下一行。 */
export function indentSelection(value: string, start: number, end: number, outdent: boolean) {
  const a = Math.min(start, end)
  const b = Math.max(start, end)
  const from = a === 0 ? 0 : value.lastIndexOf('\n', a - 1) + 1
  const last = b > a && value[b - 1] === '\n' ? b - 1 : b
  const newline = value.indexOf('\n', last)
  const to = newline < 0 ? value.length : newline
  const lines = value.slice(from, to).split('\n')
  let delta = 0
  let lineStart = from
  let cursor = a
  let endPos = b
  const quotedLists = lines.every(line => !line.trim() || listPrefix(line)?.quote)
  const text = lines.map(line => {
    // 多行统一移动源码，围栏与引用符号也随正文移动。
    let next = line
    let offset = 0
    if (quotedLists && line.trim()) {
      const quote = listPrefix(line)!.quote
      const body = line.slice(quote.length)
      next = quote + (outdent ? body.replace(/^(?:\t| {1,2})/, '') : '  ' + body)
      offset = quote.length
    } else if (lines.length === 1) next = indentList(line, 0, outdent) ?? line
    else if (outdent) next = line.replace(/^(?:\t| {1,2})/, '')
    else if (line.trim()) next = '  ' + line
    const diff = next.length - line.length
    // 逐次映射两个端点，避免删缩进时把末行选区拉回上一行。
    const at = lineStart + delta + offset
    const move = (pos: number) => pos < at ? pos : Math.max(at, pos + diff)
    cursor = move(cursor)
    endPos = move(endPos)
    lineStart += line.length + 1
    delta += diff
    return next
  }).join('\n')
  if (!delta) return null
  return {
    value: value.slice(0, from) + text + value.slice(to),
    start: a === b ? cursor : a === from ? from : cursor,
    end: endPos,
  }
}
