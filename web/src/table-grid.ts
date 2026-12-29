import { markdownGrid } from './markup-edit.ts'
import { deletionRange } from './editing.ts'

export type Grid = NonNullable<ReturnType<typeof markdownGrid>>
export type Rectangle = { r0: number; c0: number; r1: number; c1: number }
export type Cell = { row: number; col: number; start: number; end: number }
export type GridChange = { value: string; at: number }

const MAX_CELLS = 50_000
const MAX_CHARS = 1_000_000

/** 电子表格的制表符格式。单元格可被双引号包裹，含换行和连续双引号。 */
export function parseTsv(text: string): string[][] | null {
  if (!text || text.length > MAX_CHARS) return null
  const input = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const rows: string[][] = []
  let row: string[] = [], count = 0
  for (let i = 0; i <= input.length;) {
    let value = ''
    if (input[i] === '"') {
      const start = i++
      let closed = false
      while (i < input.length) {
        const ch = input[i++]
        if (ch !== '"') value += ch
        else if (input[i] === '"') { value += '"'; i++ }
        else { closed = true; break }
      }
      if (!closed || (i !== input.length && input[i] !== '\t' && input[i] !== '\n')) {
        // 非标准引号按普通文字保留，不能丢掉余下的记录。
        i = start
        value = ''
      }
    }
    while (i < input.length && input[i] !== '\t' && input[i] !== '\n') value += input[i++]
    if (++count > MAX_CELLS) return null
    row.push(value)
    if (input[i++] !== '\t') { rows.push(row); row = [] }
  }
  return rows
}

export function encodeTsv(rows: string[][]): string {
  return rows.map(row => row.map(value => /["\t\r\n]/.test(value)
    ? '"' + value.replace(/"/g, '""') + '"' : value).join('\t')).join('\n')
}

export function cellText(text: string): string {
  // 用户粘贴的是数据。保留单元格内换行，不让竖线、标签或反斜杠改变分列。
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\|*_`~\[\]]/g, '\\$&').replace(/\r\n?|\n/g, '<br>').replace(/\t/g, '&#9;')
}

export function gridCell(src: string, grid: Grid, row: number, col: number): Cell | null {
  const range = grid.rows[row]?.cells[col]
  if (!range) return null
  const raw = src.slice(range.start, range.end)
  const start = range.end - raw.trimStart().length
  return { row, col, start, end: Math.max(start, range.start + raw.trimEnd().length) }
}

export function locateCell(src: string, grid: Grid, at: number): Cell | null {
  const row = grid.rows.findIndex(r => r.line.start <= at && at <= r.line.end)
  if (row < 0) return null
  const col = grid.rows[row].cells.findIndex(c => c.start <= at && at <= c.end)
  return gridCell(src, grid, row, col)
}

export function normalizedRange({ r0, c0, r1, c1 }: Rectangle): Rectangle {
  return { r0: Math.min(r0,r1), r1: Math.max(r0,r1), c0: Math.min(c0,c1), c1: Math.max(c0,c1) }
}

/** 一次粘贴只提交一笔编辑。保留未触及的行、对齐符、列宽注释和原有换行。 */
export function fillGrid(src: string, grid: Grid, r0: number, c0: number, data: string[][]): GridChange | null {
  if (!data.length || r0 < 0 || c0 < 0 || !grid.rows[r0] || c0 >= grid.rows[0].cells.length) return null
  const original = grid.rows[0].cells.length
  const cols = data.reduce((n, row) => Math.max(n, c0 + row.length), original)
  const height = Math.max(grid.rows.length, r0 + data.length)
  if (cols * height > MAX_CELLS || data.some(r => !r.length)) return null
  const lines: string[] = []
  const sep = grid.separator
  for (let r = 0; r < height; r++) {
    const row = grid.rows[r]
    const incoming = data[r - r0]
    if (row && !incoming && original === cols) lines.push(row.line.raw)
    else {
      const parts = row?.cells.map(c => src.slice(c.start, c.end)) ?? []
      if (parts.length > original) return null
      while (parts.length < cols) parts.push('  ')
      incoming?.forEach((value, i) => { parts[c0 + i] = ' ' + cellText(value) + ' ' })
      // 无外竖线时若首格或尾格变空，需要补竖线，防止解析后列数减少。
      lines.push((row?.line.prefix ?? sep.line.prefix) + '|' + parts.join('|') + '|')
    }
    if (!r) {
      const align = sep.cells.map(c => src.slice(c.start, c.end))
      while (align.length < cols) align.push(' --- ')
      lines.push(cols === original ? sep.line.raw : sep.line.prefix + '|' + align.join('|') + '|')
    }
  }
  const value = src.slice(0, grid.rows[0].line.start) + lines.join(grid.eol) + src.slice(grid.rows.at(-1)!.line.end)
  const next = markdownGrid(value)
  if (!next || next.rows.length !== height || next.rows[0].cells.length !== cols) return null
  const dest = gridCell(value, next, r0 + data.length - 1, c0 + data.at(-1)!.length - 1)
  return dest && { value, at: dest.end }
}

export function clearGrid(src: string, grid: Grid, range: Rectangle): GridChange | null {
  const { r0, r1, c0, c1 } = normalizedRange(range)
  if (r0 < 0 || c0 < 0 || r1 >= grid.rows.length || c1 >= grid.rows[0].cells.length ||
      (r1 - r0 + 1) * (c1 - c0 + 1) > MAX_CELLS) return null
  const empty = Array.from({ length: r1 - r0 + 1 }, () => Array<string>(c1 - c0 + 1).fill(''))
  const change = fillGrid(src, grid, r0, c0, empty)
  if (!change) return null
  const dest = gridCell(change.value, markdownGrid(change.value)!, r0, c0)
  return dest && { value: change.value, at: dest.start }
}

/** 跨过格内的一个换行或转义符，不能把光标放进 <br> 的标签中。 */
export function cellAtom(src: string, cell: Cell, at: number, dir: -1 | 1) {
  const raw = src.slice(cell.start, cell.end)
  for (const item of raw.matchAll(/<br\s*\/?>|\\[\\|*_`~\[\]]|&(?:lt|gt|amp|#9);/gi)) {
    const s = cell.start + item.index
    const e = s + item[0].length
    if (dir < 0 ? at > s && at <= e : at >= s && at < e) return { start: s, end: e }
  }
  return null
}

/** 格内删除只能命中可编辑内容。换行、转义竖线和实体都是一个可见字符。 */
export function deleteCellText(src: string, cell: Cell, a: number, b: number, dir: -1 | 1): GridChange | null {
  const range = deletionRange(src, a, b, dir)
  let start = Math.max(cell.start, range.start)
  let end = Math.min(cell.end, range.end)
  if (start >= end) return null
  start = cellAtom(src, cell, start, 1)?.start ?? start
  end = cellAtom(src, cell, end, -1)?.end ?? end
  if (start === cell.start && end === cell.end) {
    // 末格或首格在无外竖线表中删空时，原分隔竖线会变成外框。
    const grid = markdownGrid(src)
    const row = grid?.rows[cell.row]
    if (grid && row && ((cell.col === 0 && !row.line.content.startsWith('|')) ||
        (cell.col === row.cells.length - 1 && !row.line.content.trimEnd().endsWith('|'))))
      return fillGrid(src, grid, cell.row, cell.col, [['']])
  }
  return { value: src.slice(0, start) + src.slice(end), at: start }
}
