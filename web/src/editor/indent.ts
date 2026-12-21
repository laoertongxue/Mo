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
  let firstChange = 0
  const text = lines.map((line, i) => {
    // 多行统一移动源码，围栏与引用符号也随正文移动。
    let next = line
    if (lines.length === 1) next = indentList(line, 0, outdent) ?? line
    else if (outdent) next = line.replace(/^(?:\t| {1,2})/, '')
    else if (line.trim()) next = '  ' + line
    const diff = next.length - line.length
    if (i === 0) firstChange = diff
    delta += diff
    return next
  }).join('\n')
  if (!delta) return null
  const cursor = Math.max(from, a + firstChange)
  return {
    value: value.slice(0, from) + text + value.slice(to),
    start: a === b ? cursor : a === from ? from : cursor,
    end: a === b ? cursor : Math.max(from, b + delta),
  }
}
