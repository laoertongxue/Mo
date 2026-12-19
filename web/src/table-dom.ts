/** 表格的 DOM 侧纯逻辑（标注/宽度/网格定位/命中）：从 main.ts 抽出便于真浏览器测试。 */
import { htmlTableInfos, tableColWidths, tableEmptyCellAt } from './markup-edit.ts'

/**
 * 给 DOM 里的 raw HTML 表（容器内/合并后/嵌套/多表）补 `data-src`：Rust 只为 HtmlBlock 根与 Markdown 表输出 data-src，
 * 容器内的原始 `<table>` 与嵌套内表没有 → 点击/光标/选区会落到块首或外层。按块源里每张受支持表的直接行/格原始区间标注。
 * DOM 中 `<table>` 的顺序与 `htmlTableInfos(src)` 的文档序一致（含嵌套内表）。
 */
export function annotateHtmlTables(el: HTMLElement, src: string): void {
  const infos = htmlTableInfos(src)
  if (!infos.length) return
  const tables = Array.from(el.querySelectorAll('table'))
  infos.forEach((info, ti) => {
    const table = tables[ti]
    if (!table) return
    if (!table.hasAttribute('data-src')) table.setAttribute('data-src', `${info.openStart}:${info.closeEnd}`)
    const rows = Array.from(table.rows)
    info.rows.forEach((row, ri) => {
      const domRow = rows[ri]
      if (!domRow) return
      const domCells = Array.from(domRow.children).filter((c): c is HTMLTableCellElement => c instanceof HTMLTableCellElement)
      row.cells.forEach((cell, ci) => {
        const dom = domCells[ci]
        if (!dom || dom.hasAttribute('data-src')) return
        // 空单元格（contentStart===contentEnd）：用开标签 `<td>` 的区间（投影为空文本、r.e 仍是内容起点）。
        // 这样 sourceToDom 在格内返回 null → caretRect 走 fallbackCaretRect 落到该 td 自身矩形，
        // 不会爬到外层表/引用上按别的单元格文字定位；domToSource 仍返回 r.e=内容起点。
        const range =
          cell.contentStart === cell.contentEnd && cell.contentStart === cell.openEnd
            ? `${cell.start}:${cell.openEnd}`
            : `${cell.contentStart}:${cell.contentEnd}`
        dom.setAttribute('data-src', range)
      })
    })
  })
}

/** 应用列宽：多/嵌套表逐表按各自 colgroup（或单表表尾 mo-cols 注释）；Markdown 容器表同表尾注释。 */
export function applyTableWidths(el: HTMLElement, src: string): void {
  const infos = htmlTableInfos(src)
  const tables = infos.length ? Array.from(el.querySelectorAll('table')) : [el.querySelector('table')]
  tables.forEach((table, ti) => {
    if (!table) return
    const widths = tableColWidths(src, ti)
    if (!widths.length) return
    table.style.tableLayout = 'fixed'
    // 只取该表自己的 colgroup（嵌套内表的 colgroup 不属于外层表）。
    const cols = Array.from(table.children)
      .filter((c) => c.tagName === 'COLGROUP')
      .flatMap((cg) => Array.from(cg.children).filter((c) => c.tagName === 'COL'))
    if (cols.length) {
      // 合并后的 HTML 表按视觉列设宽：cell 带 colspan，不能按子节点序号套。
      cols.forEach((colEl, i) => {
        const w = widths[i]
        if (w && colEl instanceof HTMLElement) colEl.style.width = `${w}px`
      })
      return
    }
    ;[...table.rows].forEach((tr) => {
      ;[...tr.children].forEach((cell, i) => {
        const w = widths[i]
        if (w && cell instanceof HTMLElement) cell.style.width = `${w}px`
      })
    })
  })
}

/** 点击格在视觉网格中的行列（colspan/rowspan 会移位；Markdown 表恒为 1）。 */
export function tableCellGridPos(
  table: HTMLTableElement,
  cell: HTMLTableCellElement,
): { row: number; col: number; colspan: number; rowspan: number } {
  const rows = [...table.rows]
  const carry: number[] = []
  let found: { row: number; col: number; colspan: number; rowspan: number } | null = null
  for (let r = 0; r < rows.length && !found; r++) {
    let col = 0
    const next: number[] = []
    for (const c of [...rows[r]!.children] as HTMLTableCellElement[]) {
      if (!(c instanceof HTMLTableCellElement)) continue
      while ((carry[col] ?? 0) > 0) col++
      const cs = Math.max(1, c.colSpan || 1)
      const rs = Math.max(1, c.rowSpan || 1)
      if (c === cell) found = { row: r, col, colspan: cs, rowspan: rs }
      if (rs > 1) for (let k = 0; k < cs; k++) next[col + k] = Math.max(next[col + k] ?? 0, rs - 1)
      col += cs
    }
    for (let c = 0; c < carry.length; c++) {
      const n = carry[c] ?? 0
      if (n > 1) next[c] = Math.max(next[c] ?? 0, n - 1)
    }
    carry.length = 0
    for (let k = 0; k < next.length; k++) carry[k] = next[k] ?? 0
  }
  return (
    found ?? {
      row: cell.parentElement instanceof HTMLTableRowElement ? cell.parentElement.rowIndex : 0,
      col: cell.cellIndex,
      colspan: Math.max(1, cell.colSpan || 1),
      rowspan: Math.max(1, cell.rowSpan || 1),
    }
  )
}

/** 命中的格：只认直接属于该表的 td/th（嵌套内表的格不算外层表）。 */
export function cellAt(table: HTMLTableElement, el: Element): { r: number; c: number } | null {
  const cell = el.closest('td, th')
  // 嵌套表：内层格只属于内层表，外层表的监听/框选不能把它算成自己的格。
  if (!cell || !table.contains(cell) || cell.closest('table') !== table) return null
  const row = cell.parentElement
  if (!(row instanceof HTMLTableRowElement)) return null
  const r = [...table.rows].indexOf(row)
  const c = [...row.children].indexOf(cell)
  if (r < 0 || c < 0) return null
  return { r, c }
}

/**
 * 空 raw HTML 单元格（`<td></td>`，contentStart===openEnd）：sourceToDom 会因零长文本爬到外层表/引用按别格文字定位，
 * 直接给出该格自身矩形（行高/内边距内），供 drawCaret 在加行后的新空格里画出光标。
 */
export function tableEmptyCellRect(root: HTMLElement, src: string, offset: number): DOMRect | null {
  const tables = Array.from(root.querySelectorAll('table'))
  const rectFor = (table: HTMLTableElement | undefined, row: number, cellIndex: number): DOMRect | null => {
    const tr = table?.rows[row]
    if (!table || !tr) return null
    const tds = Array.from(tr.children).filter((c): c is HTMLTableCellElement => c instanceof HTMLTableCellElement)
    const td = tds[cellIndex]
    if (!td) return null
    const r = td.getBoundingClientRect()
    const cs = getComputedStyle(td)
    const padL = parseFloat(cs.paddingLeft) || 0
    const padT = parseFloat(cs.paddingTop) || 0
    const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 16) * 1.5
    const h = Math.max(12, Math.min(Math.max(12, r.height - padT * 2), lh))
    return new DOMRect(r.left + Math.min(padL, Math.max(0, r.width - 1)), r.top + padT, 0, h)
  }
  // Markdown 表（含容器）：新空格 td data-src 是格区间（空格），内容起点=格尾。
  const md = tableEmptyCellAt(src, offset)
  if (md !== null) return rectFor(tables[md.table], md.row, md.cell)
  // raw HTML 表（容器/合并/嵌套/多表）：真正空格 contentStart===contentEnd===openEnd 或纯空白格。
  const infos = htmlTableInfos(src)
  if (!infos.length) return null
  for (const info of infos) {
    for (const row of info.rows) {
      for (const cell of row.cells) {
        if (cell.contentStart !== cell.contentEnd || offset !== cell.contentStart) continue
        return rectFor(tables[info.index], row.index, cell.cellIndex)
      }
    }
  }
  return null
}
