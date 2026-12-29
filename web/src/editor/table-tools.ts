import { isHtmlTable, markdownGrid, remapTableColumns, tableAddRow, tableCellStart, tableDeleteRowAt, tableRowCount } from '../markup-edit.ts'
import { gridCell, type GridChange } from '../table-grid.ts'

export type TableAxis = 'row' | 'col'
export type AxisEdit = { axis: TableAxis; row: number; col: number } &
  ({ kind: 'delete' } | { kind: 'insert' | 'move'; to: number })

/** to 是操作完成后的索引。表头不参与行移动，列移动连同表头、对齐及宽度一起完成。 */
export function editTableAxis(src: string, edit: AxisEdit): GridChange | null {
  const grid = markdownGrid(src)
  if (!grid || isHtmlTable(src)) return null
  const { axis, row, col, kind } = edit
  const rows = grid.rows
  const width = rows[0].cells.length
  if (!Number.isInteger(row) || !Number.isInteger(col) || !rows[row] || col < 0 || col >= width ||
      rows.some(r => r.cells.length > width)) return null
  const vertical = axis === 'row'
  const from = vertical ? row : col
  const size = vertical ? rows.length : width
  const to = edit.kind === 'delete' ? Math.min(from, size - 2) : edit.to
  if (kind !== 'insert' && (size <= 1 || (vertical && !from))) return null
  if (kind !== 'delete' && (!Number.isInteger(to) || to < (vertical ? 1 : 0) ||
      to > size || (kind === 'move' && (to === from || to === size)))) return null
  let value: string
  if (!vertical) {
    const order: (number | null)[] = Array.from({ length: size }, (_, i) => i)
    if (kind !== 'insert') order.splice(from, 1)
    if (kind !== 'delete') order.splice(to, 0, kind === 'insert' ? null : from)
    value = remapTableColumns(src, order)
  } else if (kind === 'insert') value = insertTableRow(src, to, 0)
  else if (kind === 'delete') value = tableDeleteRowAt(src, from)
  else {
    const first = Math.min(from, to), last = Math.max(from, to)
    const lines = rows.slice(first, last + 1).map(r => r.line.raw)
    lines.splice(to - first, 0, ...lines.splice(from - first, 1))
    value = src.slice(0, rows[first].line.start) + lines.join(grid.eol) + src.slice(rows[last].line.end)
  }
  const next = markdownGrid(value)
  const delta = kind === 'move' ? 0 : kind === 'insert' ? 1 : -1
  if (!next || value === src || next.rows.length !== rows.length + (vertical ? delta : 0) ||
      next.rows[0].cells.length !== width + (vertical ? 0 : delta)) return null
  const r = vertical ? to : row
  const c = vertical ? Math.min(col, next.rows[r].cells.length - 1) : to
  const cell = gridCell(value, next, r, c)
  return cell && { value, at: cell.start }
}

// 复用原有空行生成逻辑，保留列表、引用前缀及表尾列宽注释。
export function insertTableRow(src: string, row: number, table: number): string {
  const count = tableRowCount(src, table)
  if (isHtmlTable(src) || !Number.isInteger(row) || row < 1 || row > count) return src
  const before = tableCellStart(src, row, 0, table)
  const added = tableAddRow(src, table)
  if (before == null || added === src) return added
  const last = tableCellStart(added, tableRowCount(src, table), 0, table)
  if (last == null) return src
  const start = added.lastIndexOf('\n', last - 1) + 1
  const at = src.lastIndexOf('\n', before - 1) + 1
  const line = added.slice(start).split(/\r?\n/, 1)[0]
  return src.slice(0, at) + line + (src.includes('\r\n') ? '\r\n' : '\n') + src.slice(at)
}

export function alignColumns(src: string, table: number, left: number, right: number, align: 'left' | 'center' | 'right'): string {
  const head = tableCellStart(src, 0, 0, table)
  if (head == null) return src
  const start = src.indexOf('\n', head) + 1
  if (!start) return src
  const end = src.indexOf('\n', start)
  const stop = end < 0 ? src.length : end
  let col = -1
  const separator = src.slice(start, stop).replace(/:?-+:?/g, (token) => {
    col++
    if (col < left || col > right) return token
    const dash = token.replace(/:/g, '').padEnd(3, '-')
    return align === 'center' ? `:${dash}:` : align === 'right' ? `${dash}:` : dash
  })
  return src.slice(0, start) + separator + src.slice(stop)
}
