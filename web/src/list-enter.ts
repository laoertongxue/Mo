/** 引用符后至多一个空格属于引用，其余是列表缩进。 */
export function quotePrefix(line: string): string {
  return /^(?:[ \t]*>[ \t]?)+/.exec(line)?.[0] ?? ''
}

const LIST_RE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(?:\[[ xX]\]([ \t]+|$))?/
const width = (s: string) => s.replace(/\t/g, '    ').length

export function listPrefix(line: string) {
  const quote = quotePrefix(line)
  const m = LIST_RE.exec(line.slice(quote.length))
  if (!m) return null
  const indent = m[1]!
  const marker = m[2]!
  const space = m[3]!
  const task = m[4] == null ? '' : '[ ]' + (m[4] || ' ')
  if (marker.length > 10) return null
  const next = marker.replace(/^\d+/, n => String(Number(n) + 1).padStart(n.length, '0'))
  return {
    quote, indent, length: quote.length + m[0].length,
    sibling: quote + indent + next + space + task,
    continuation: quote + indent + ' '.repeat(marker.length) + space,
  }
}

export type ListEnterResult = { value: string; sel: number }

// 引用和列表块也能包含围栏，示例中的列表符号必须按字面保留。
function inFence(before: string, quote: string): boolean {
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
  if (!item && !quote) return null
  const before = norm.slice(0, start)
  const insert = (at: number, text: string) => ({
    value: norm.slice(0, at) + text + norm.slice(at), sel: at + text.length,
  })
  if (inFence(before, quote)) return quote ? insert(caret, '\n' + quote) : null
  const prefix = item?.length ?? quote.length
  if (caret < start + prefix) return null
  if (hard) return insert(caret, '\\\n' + (item?.continuation ?? quote))

  if (!line.slice(prefix).trim()) {
    // 空子项回到最近的父列表，空引用仅退一层。
    let replacement = item ? quote : quotePrefix(quote.slice(0, quote.lastIndexOf('>')))
    if (item?.indent) {
      for (const prev of before.trimEnd().split('\n').reverse()) {
        if (quotePrefix(prev) !== quote) break
        const parent = listPrefix(prev)
        if (parent && width(parent.indent) < width(item.indent)) {
          replacement = parent.sibling
          break
        }
      }
    }
    if (replacement) return { value: before + replacement + norm.slice(end), sel: start + replacement.length }
    const head = start ? before + '\n' : ''
    const tail = end < norm.length ? '\n' + norm.slice(end) : ''
    return { value: head + '\u200b' + tail, sel: head.length + 1 }
  }

  if (!item) return insert(caret, '\n' + quote)
  // 父项行尾续写时，保留其子列表和缩进续行。
  let at = caret
  while (at >= end && at < norm.length) {
    const next = norm.indexOf('\n', at + 1)
    const stop = next < 0 ? norm.length : next
    const child = norm.slice(at + 1, stop)
    if (!child.startsWith(quote)) break
    const body = child.slice(quote.length)
    if (!body.trim() || width(/^[ \t]*/.exec(body)![0]) <= width(item.indent)) break
    at = stop
  }
  return insert(at, '\n' + item.sibling)
}
