/** 引用符后至多一个空格属于引用，其余是列表缩进。 */
export function quotePrefix(line: string): string {
  return /^(?:[ \t]*>[ \t]?)+/.exec(line)?.[0] ?? ''
}

const LIST_RE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+|$)(?:\[[ xX]\]([ \t]+|$))?/

export function indentWidth(s: string) {
  let column = 0
  for (const c of s) column += c === '\t' ? 4 - column % 4 : 1
  return column
}

export function listPrefix(line: string) {
  const quote = quotePrefix(line)
  const m = LIST_RE.exec(line.slice(quote.length))
  if (!m) return null
  const indent = m[1]!
  const marker = m[2]!
  const space = m[3] || ' '
  const task = m[4] == null ? '' : '[ ]' + (m[4] || ' ')
  if (marker.length > 10) return null
  const next = marker.replace(/^\d+/, n => String(Math.min(999999999, Number(n) + 1)).padStart(n.length, '0'))
  return {
    quote, indent, marker, length: quote.length + m[0].length,
    column: indentWidth(indent), content: indentWidth(indent + marker + space),
    sibling: quote + indent + next + space + task,
    continuation: quote + indent + ' '.repeat(marker.length) + space,
  }
}

type Item = NonNullable<ReturnType<typeof listPrefix>>

/** 从当前项往前找同级或父项。跳过更深的子树，不能越过引用边界或正文段落。 */
export function previousItem(value: string, start: number, quote: string, maxColumn: number) {
  while (start > 0) {
    const end = start - 1
    start = end ? value.lastIndexOf('\n', end - 1) + 1 : 0
    const line = value.slice(start, end)
    if (quote && line.trimEnd() === quote.trimEnd()) continue
    if (!line.startsWith(quote)) break
    const body = line.slice(quote.length)
    if (!body.trim()) continue
    const prev = listPrefix(line)
    if (prev?.quote === quote && prev.column <= maxColumn) return { ...prev, start }
    if (!/^[ \t]/.test(body)) break
  }
  return null
}

/** 项末尾包括缩进续行、子列表和它们之间的空行，不含下一项之前的分隔空行。 */
export function listItemEnd(value: string, end: number, item: Item): number {
  let at = end
  while (at < value.length) {
    const next = value.indexOf('\n', at + 1)
    const stop = next < 0 ? value.length : next
    const line = value.slice(at + 1, stop)
    at = stop
    if (item.quote && line.trimEnd() === item.quote.trimEnd()) continue
    if (!line.startsWith(item.quote)) break
    const body = line.slice(item.quote.length)
    if (!body.trim()) continue
    if (indentWidth(/^[ \t]*/.exec(body)![0]) < item.content) break
    end = stop
  }
  return end
}

export type ListEnterResult = { value: string; sel: number }

// 引用和列表块也能包含围栏，示例中的列表符号必须按字面保留。
export function inFence(before: string, quote: string): boolean {
  if (!/`{3}|~{3}/.test(before)) return false
  let fence = ''
  for (const line of before.slice(0, -1).split('\n')) {
    if (!line.startsWith(quote)) {
      fence = ''
      continue
    }
    const body = line.slice(quote.length).trimStart()
    const run = /^(`{3,}|~{3,})/.exec(body)?.[0]
    if (fence) {
      if (run?.startsWith(fence) && body.trimEnd() === run) fence = ''
    } else {
      const start = line.slice(listPrefix(line)?.length ?? quote.length).trimStart()
      fence = /^(`{3,}|~{3,})/.exec(start)?.[0] ?? ''
    }
  }
  return !!fence
}

export function tryListEnter(norm: string, caret: number, hard = false): ListEnterResult | null {
  if (caret < 0 || caret > norm.length) return null
  const start = caret ? norm.lastIndexOf('\n', caret - 1) + 1 : 0
  const nl = norm.indexOf('\n', caret)
  const end = nl < 0 ? norm.length : nl
  const line = norm.slice(start, end)
  const quote = quotePrefix(line)
  const item = listPrefix(line)
  const before = norm.slice(0, start)
  // Shift+Enter 产生的缩进续行仍属于原项，再按 Enter 应能继续同级列表。
  if (!item && start && before.endsWith('\\\n')) {
    const parent = previousItem(norm, start, quote, Infinity)
    if (parent && line.startsWith(parent.continuation) && caret >= start + parent.continuation.length &&
        !inFence(before, quote)) {
      const text = hard ? '\\\n' + parent.continuation : '\n' + parent.sibling
      return { value: norm.slice(0, caret) + text + norm.slice(caret), sel: caret + text.length }
    }
  }
  if (!item && !quote) return null
  const insert = (at: number, text: string) => ({
    value: norm.slice(0, at) + text + norm.slice(at), sel: at + text.length,
  })
  if (inFence(before, quote)) return quote ? insert(caret, '\n' + quote) : null
  const prefix = item?.length ?? quote.length
  if (caret < start + prefix) return null
  if (hard) return insert(caret, '\\\n' + (item?.continuation ?? quote))

  const subtreeEnd = item ? listItemEnd(norm, end, item) : end
  if (!line.slice(prefix).trim() && subtreeEnd === end) {
    // 空子项回到最近的父列表，空引用仅退一层。
    let replacement = item ? quote : quotePrefix(quote.slice(0, quote.lastIndexOf('>')))
    if (item?.indent) {
      const parent = previousItem(norm, start, quote, item.column - 1)
      if (parent && parent.content <= item.column) replacement = parent.sibling
    }
    if (replacement) return { value: before + replacement + norm.slice(end), sel: start + replacement.length }
    const head = start ? before + '\n' : ''
    const tail = end < norm.length ? '\n' + norm.slice(end) : ''
    return { value: head + '\u200b' + tail, sel: head.length + 1 }
  }

  if (!item) return insert(caret, '\n' + quote)
  // 父项行尾续写时，保留其子列表和缩进续行。
  const at = caret === end ? subtreeEnd : caret
  return insert(at, '\n' + item.sibling)
}
