import { indentWidth, inFence, listItemEnd, listPrefix, previousItem, quotePrefix } from '../list-enter.ts'
import { indentList } from '../markup-edit.ts'

type Item = NonNullable<ReturnType<typeof listPrefix>>

/** 同层选中的最后一项即使只选到标题，也要带上未选中的子树。 */
function selectedEnd(value: string, from: number, last: number, first: Item) {
  let at = from
  let item = first
  for (;;) {
    const newline = value.indexOf('\n', at)
    const end = listItemEnd(value, newline < 0 ? value.length : newline, item)
    if (end >= last) return end
    at = end + 1
    while (at <= last) {
      const next = value.indexOf('\n', at)
      const line = value.slice(at, next < 0 ? value.length : next)
      if (line.trimEnd() !== first.quote.trimEnd()) {
        const sibling = listPrefix(line)
        if (!sibling || sibling.quote !== first.quote || sibling.column !== first.column) return null
        item = sibling
        break
      }
      if (next < 0) return end
      at = next + 1
    }
    if (at > last) return end
  }
}

function moveItems(value: string, from: number, last: number, first: Item, outdent: boolean, rendered: boolean) {
  const { column, quote } = first
  const prev = previousItem(value, from, quote, outdent ? column - 1 : column)
  const parent = prev && (outdent ? prev.content <= column : prev.column === column) ? prev : null
  // 正文里没有上一个同级项时，不能靠堆空格把首项变成代码块。源码保留手动缩进。
  if (!parent && rendered && (!outdent || !column)) return null
  const target = parent ? (outdent ? parent.column : parent.content) : Math.max(0, column + (outdent ? -2 : 2))
  const delta = target - column
  if (!delta) return null
  const to = selectedEnd(value, from, last, first)
  if (to === null) return null

  // 新建有序子列表必须从 1 开始才能打断父项正文。已有同级则接着编号。
  const ordered = first.marker.length > 1 && parent
  const adjacent = !ordered || outdent ? parent : previousItem(value, from, quote, target)
  let number = adjacent?.column === target && adjacent.marker.endsWith(first.marker.slice(-1))
    ? parseInt(adjacent.marker, 10) + 1 : 1
  let extra = 0
  function shift(line: string) {
    if (!line.startsWith(quote)) return line
    const body = line.slice(quote.length)
    if (!body.trim()) return line
    const indent = /^[ \t]*/.exec(body)![0]
    const depth = indentWidth(indent)
    const item = depth === column ? listPrefix(line) : null
    let rest = body.slice(indent.length)
    if (item) {
      extra = 0
      if (ordered && item.marker.endsWith(first.marker.slice(-1))) {
        const padding = item.marker.startsWith('0') ? item.marker.length - 1 : 1
        const digits = String(Math.min(999999999, number++)).padStart(padding, '0')
        extra = digits.length + 1 - item.marker.length
        rest = digits + rest.slice(item.marker.length - 1)
      }
    }
    return quote + ' '.repeat(item ? target : depth + delta + extra) + rest
  }
  return { to, shift, offset: quote.length }
}

/** textarea 使用 LF 和 UTF-16。终点恰在下一行首时不改下一行。 */
export function indentSelection(
  value: string, start: number, end: number, outdent: boolean, mode: 'source' | 'list' | 'plain' = 'source',
) {
  const a = Math.min(start, end)
  const b = Math.max(start, end)
  let from = a === 0 ? 0 : value.lastIndexOf('\n', a - 1) + 1
  const last = b > a && value[b - 1] === '\n' ? b - 1 : b
  const newline = value.indexOf('\n', last)
  const firstEnd = value.indexOf('\n', from)
  const line = value.slice(from, firstEnd < 0 ? value.length : firstEnd)
  let first = mode === 'plain' ? null : listPrefix(line)
  if (!first && mode === 'list') {
    const quote = quotePrefix(line)
    const depth = indentWidth(/^[ \t]*/.exec(line.slice(quote.length))![0])
    const owner = previousItem(value, from, quote, depth - 1)
    if (!owner || owner.content > depth || inFence(value.slice(0, from), quote)) return null
    first = owner
    from = owner.start
  }
  if (first && inFence(value.slice(0, from), first.quote)) first = null
  const move = first ? moveItems(value, from, last, first, outdent, mode === 'list') : null
  if (!move && (mode === 'list' || (first && outdent && !first.column))) return null
  const to = move?.to ?? (newline < 0 ? value.length : newline)
  const lines = value.slice(from, to).split('\n')
  let delta = 0
  let lineStart = from
  let cursor = a
  let endPos = b
  const text = lines.map(line => {
    let next = line
    if (move) next = move.shift(line)
    else if (lines.length === 1) next = indentList(line, 0, outdent) ?? line
    else if (outdent) next = line.replace(/^(?:\t| {1,2})/, '')
    else if (line.trim()) next = '  ' + line
    const diff = next.length - line.length
    // 逐次映射两个端点，不能把选区扩大到自动跟随的子树。
    const at = lineStart + delta + (move?.offset ?? 0)
    const map = (pos: number) => pos < at ? pos : Math.max(at, pos + diff)
    cursor = map(cursor)
    endPos = map(endPos)
    lineStart += line.length + 1
    delta += diff
    return next
  }).join('\n')
  if (text === value.slice(from, to)) return null
  return {
    value: value.slice(0, from) + text + value.slice(to),
    start: a === b ? cursor : a === from ? from : cursor,
    end: endPos,
  }
}
