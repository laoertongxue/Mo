import type { TextChange } from './writing.ts'

export type TidyRange = { start: number; end: number }
export type TidyLine = TidyRange & { line: number; changes: TextChange[] }

// 只修改相邻文字之间的空格和标点。片段末尾可能紧跟 Markdown 标记，不当作句末。
function collectChanges(text: string, base: number, atEol: boolean, changes: TextChange[]) {
  if (!/\p{Script=Han}/u.test(text)) return
  for (const match of text.matchAll(/\p{Script=Han}(?=[A-Za-z0-9])|[A-Za-z0-9](?=\p{Script=Han})/gu)) {
    const start = base + match.index + match[0].length
    changes.push({ start, end: start, text: ' ' })
  }
  for (const m of text.matchAll(/(\p{Script=Han}|[A-Za-z0-9]) *([,!?;:])( *)(?=\p{Script=Han}|$)/gu)) {
    const eol = m.index + m[0].length === text.length
    if (eol && (!atEol || !/\p{Script=Han}/u.test(m[1]))) continue
    // Markdown 行尾双空格表示硬换行。
    const end = base + m.index + m[0].length - (eol ? m[3].length : 0)
    const start = base + m.index + m[1].length
    changes.push({ start, end, text: '，！？；：'[',!?;:'.indexOf(m[2])] })
  }
  for (const m of text.matchAll(/(\p{Script=Han}) +(?=[，。！？、；：])|([，。！？、；：]) +(?=\p{Script=Han})/gu)) {
    const start = base + m.index + (m[1] ?? m[2]).length
    changes.push({ start, end: base + m.index + m[0].length, text: '' })
  }
}

// 括号内允许嵌套、转义。遇到跨行或无法判断的定界符，整个块保留。
function balancedEnd(line: string, start: number, open: string, close: string) {
  let depth = 1
  let quote = ''
  for (let i = start + 1; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') i++
    else if (quote) {
      if (ch === quote) quote = ''
    } else if (open === '(' && ch === '<') quote = '>'
    else if (open === '(' && (ch === '"' || ch === "'") && /\s/.test(line[i - 1])) quote = ch
    else if (open === '[' && (ch === '`' || ch === '<')) return -1
    else if (ch === open) depth++
    else if (ch === close && --depth === 0) return i + 1
  }
  return -1
}

function proseChanges(line: string, base: number): TextChange[] | null {
  const changes: TextChange[] = []
  const tokens = /`+|\$+|!?\[|<|\\|\]|[|@]|https?:\/\/|www\.|:\/\//gi
  let last = 0
  for (let m; (m = tokens.exec(line)); ) {
    let start = m.index
    const token = m[0]
    let end = tokens.lastIndex
    if (token[0] === '`' || token[0] === '$') {
      const runs = token[0] === '`' ? /`+/g : /\$+/g
      runs.lastIndex = end
      let close
      while ((close = runs.exec(line)) && close[0] !== token) { /* 只认等长定界符 */ }
      if (!close || line[close.index - 1] === '\\') return null
      end = runs.lastIndex
    } else if (token.endsWith('[')) {
      end = balancedEnd(line, end - 1, '[', ']')
      if (end < 0 || line[end] === ':') return null
      if (line[end] === '(') end = balancedEnd(line, end, '(', ')')
      if (end < 0) return null
    } else if (token === '<') {
      const link = /^<https?:\/\/[^\s<>]+>/i.exec(line.slice(start))
      if (!link) return null
      end = start + link[0].length
    } else if (token === '|' || token === ']' || token === '\\') {
      return null
    } else {
      if (token === '@' || token === '://') {
        while (start > last && /[A-Za-z0-9._%+-]/.test(line[start - 1])) start--
      }
      // 裸网址的路径、参数也可含中文标点，不能据此截断保护范围。
      while (end < line.length && !/[\s<>`\[\]]/.test(line[end])) end++
    }
    collectChanges(line.slice(last, start), base + last, false, changes)
    last = tokens.lastIndex = end
  }
  collectChanges(line.slice(last), base + last, true, changes)
  return changes.sort((a, b) => a.start - b.start)
}

/** 只传完整的正文块。先识别语法，再按原文 UTF-16 区间筛选，选区不能切开保护。 */
export function tidyLines(block: string, base = 0, firstLine = 1): TidyLine[] {
  const rows: TidyLine[] = []
  if (!/\p{Script=Han}/u.test(block)) return rows
  let line = firstLine
  for (const match of block.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
    const value = match[0]
    if (value[0] === '\n' || value[0] === '\r') {
      line++
      continue
    }
    // 引用和列表里也能嵌套代码、表格、定义和数学块。
    const body = value.replace(/^(?: {0,3}>)+ ?/, '').replace(/^ {0,3}(?:[-*+]|\d+[.)]) /, '')
    if (/^(?: {4}| {0,3}(?:\t|`{3}|~{3}|\$\$|---|\+\+\+|:::|\[.*\]:))/.test(body)) return []
    const start = base + match.index
    const changes = proseChanges(value, start)
    if (!changes) return []
    if (changes.length) rows.push({ line, start, end: start + value.length, changes })
  }
  return rows
}

export function inTidyRange(rows: TidyLine[], range: TidyRange): TidyLine[] {
  const result: TidyLine[] = []
  for (const row of rows) {
    if (row.end <= range.start || row.start >= range.end) continue
    const changes = row.changes.filter(c => c.start === c.end
      ? c.start > range.start && c.end < range.end
      : c.start >= range.start && c.end <= range.end)
    if (changes.length) result.push({ ...row, changes })
  }
  return result
}

export function offsetAfterTidy(at: number, changes: TextChange[]) {
  let delta = 0
  for (const c of changes) {
    if (at <= c.start) break
    if (at < c.end) return c.start + delta + c.text.length
    delta += c.text.length - (c.end - c.start)
  }
  return at + delta
}
