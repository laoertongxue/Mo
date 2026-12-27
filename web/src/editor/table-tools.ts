import { isHtmlTable, tableAddRow, tableCellStart, tableRowCount } from '../markup-edit.ts'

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
