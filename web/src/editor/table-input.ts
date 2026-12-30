import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { cur } from '../documents/session'
import { renderStats, reportFailure } from '../app/status'
import { sourceOf, blockMeta } from './block-source'
import { queueCaretEdit } from './replace-selection'
import { wireTableControls } from './table-controls'
import { editTableAxis, type AxisEdit } from './table-tools'
import { markdownGrid } from '../markup-edit'
import { rawToNorm, normToRaw } from '../proxy'
import { KIND } from '../virtual'
import { MAX_HTML } from '../paste-html'
import { cellAtom, cellText, clearGrid, deleteCellText, encodeTsv, fillGrid, gridCell, locateCell,
  normalizedRange, parseTsv, type GridChange, type Grid, type Rectangle } from '../table-grid'
import { editorState, selection } from './session'
import { proxy } from './instance'
import { readOnly } from './modes'
import { clearCellRange, tableState } from './tables'
import { moveTableInput, typingState } from './typing'
import { clearSpan } from './actions'
import { drawCaret } from './caret'
import { askInApp } from '../ui/dialogs'
import { modalLayerOpen } from './focus'

// 浮层可从非活动表触发。排队后重新取源码、核对挂载身份，后续快打沿用新单元格的落点。
function applyAxisEdit(table: HTMLTableElement, index: number, edit: AxisEdit) {
  const owner = cur()
  if (!owner) return
  const { id: tab, rev, path } = owner
  const { historyVisit, viewMode } = editorState
  proxy.ta.focus({ preventScroll: true })
  queueCaretEdit(tab, async () => {
    const src = await sourceOf(index, tab)
    if (!src || owner !== cur() || owner.rev !== rev || owner.path !== path || readOnly ||
        historyVisit !== editorState.historyVisit || viewMode !== editorState.viewMode ||
        !table.isConnected || editorState.v.nodeAt(index) !== table.parentElement) return
    const change = editTableAxis(src, edit)
    if (!change) {
      renderStats('表格没有变化，已保留原内容')
      return
    }
    const meta = blockMeta(tab, index)
    if (!meta) return
    clearCellRange()
    const out = await invoke<EditOut>('edit', {
      tab, start: meta.u16_start, end: meta.u16_start + src.length, text: change.value, merge: false,
    })
    if (out.caret_block === index && out.caret_source === change.value) out.caret_u16 = change.at
    return out
  })
  void editorState.lastEdit?.catch(error => reportFailure('表格操作失败 · ' + String(error)))
}

function activeTable() {
  if (editorState.viewMode === 'source' || editorState.srcComposing || proxy.ime.isComposing ||
      readOnly || document.activeElement !== proxy.ta) return false
  const run = typingState.inputRun
  // 刚执行 /表格，画面可能还在等第一笔渲染，输入代理已有正确的表格模板。
  const pending = run?.cell?.value === proxy.ta.value
  if (!pending && (editorState.wholeDoc || editorState.activeBlock < 0 || run?.newParagraph ||
      editorState.v.metaAt(editorState.activeBlock)?.kind !== KIND.TABLE)) return false
  const span = selection.spanSel
  return (!span || span.aBlock === span.fBlock) && !modalLayerOpen()
}

export function selectedCells() {
  const range = tableState.cellRange
  if (!range || range.index !== editorState.activeBlock || !range.table.isConnected ||
      range.table.dataset.tableKind !== 'md' || (range.c0 === range.c1 && range.r0 === range.r1) ||
      !editorState.v.nodeAt(range.index)?.contains(range.table)) return null
  return range
}

export function explainCellSelection() {
  renderStats('已选中多个单元格，点选一格输入，或按退格键清空选区')
}

function selectedOffsets() {
  const span = selection.spanSel
  if (!span) return [proxy.ta.selectionStart, proxy.ta.selectionEnd]
  return [rawToNorm(editorState.activeRaw, Math.min(span.aRaw, span.fRaw)),
    rawToNorm(editorState.activeRaw, Math.max(span.aRaw, span.fRaw))]
}

function setCell(change: GridChange | null) {
  if (!change) return
  const { value, at } = change
  const write = proxy.ta.value !== value
  clearSpan()
  clearCellRange()
  proxy.setValue(value, at)
  moveTableInput(value, at, write)
  if (!write && value === editorState.activeNorm) {
    editorState.caretRaw = normToRaw(editorState.activeRaw, at)
    drawCaret()
  }
}

function clearCells(grid: Grid, range: Rectangle) {
  const change = clearGrid(proxy.ta.value, grid, range)
  if (change) setCell(change)
  else renderStats('无法安全清空该区域，已保留原表格')
}

export function copyCellRange() {
  const range = selectedCells()
  if (!range || !activeTable()) return
  const { r0, r1, c0, c1 } = normalizedRange(range)
  const cells: string[][] = []
  for (let r = r0; r <= r1; r++) {
    const row = range.table.rows[r]
    if (!row) return
    const values: string[] = []
    for (let c = c0; c <= c1; c++) values.push(row.cells[c]?.innerText ?? '')
    cells.push(values)
  }
  const text = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g,'<br>')
  const html = '<table>' + cells.map(row => '<tr>' + row.map(s => '<td>' + text(s) + '</td>').join('') + '</tr>').join('') + '</table>'
  const lines = cells.map(row => '| ' + row.map(cellText).join(' | ') + ' |')
  lines.splice(1, 0, '|' + ' --- |'.repeat(c1 - c0 + 1))
  return { plain: encodeTsv(cells), markdown: lines.join('\n'), html, range }
}

export function clearCopiedCells(range: Rectangle) {
  if (!activeTable() || range !== selectedCells()) return
  const grid = markdownGrid(proxy.ta.value)
  if (grid) clearCells(grid, range)
}

/** 表格剪贴板只取文字，不将 HTML 标签或电子表格中的公式节点写到文稿。 */
function pastedTable(html: string): string[][] | null {
  if (!html || html.length > MAX_HTML || !/<table\b/i.test(html)) return null
  const template = document.createElement('template')
  template.innerHTML = html
  template.content.querySelectorAll('style,script,noscript,iframe,object').forEach(el => el.remove())
  const tables = template.content.querySelectorAll('table')
  if (tables.length !== 1) return null
  const table = tables[0]
  table.remove()
  if (template.content.textContent?.trim()) return null
  table.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
  const rows: string[][] = []
  for (const tr of table.rows) {
    if (!tr.cells.length) continue
    if ([...tr.cells].some(td => td.rowSpan !== 1 || td.colSpan !== 1)) return null
    rows.push([...tr.cells].map(td => td.textContent ?? ''))
  }
  return rows.length ? rows : null
}

function pasteCells(e: ClipboardEvent) {
  const data = e.clipboardData
  if (!data || !activeTable()) return
  const plain = data.getData('text/plain')
  const html = data.getData('text/html')
  const range = selectedCells()
  if (!range && !/[\t\r\n|]/.test(plain) && !/<(?:table|br)\b/i.test(html)) return
  const src = proxy.ta.value
  const grid = markdownGrid(src)
  const [a, b] = selectedOffsets()
  const target = grid && locateCell(src, grid, a)
  if (!grid || (!target && !range)) return
  const rich = pastedTable(html)
  const rows = rich ?? (plain.includes('\t') ? parseTsv(plain) : null)
  if (!plain && !rows) return
  e.preventDefault()
  e.stopPropagation()
  if (plain.length > MAX_HTML || (!rows && plain.includes('\t'))) {
    renderStats('粘贴数据过大，请分批粘贴')
    return
  }
  const start = range ? normalizedRange(range) : null
  if (rows || start) {
    const r = start?.r0 ?? target!.row, c = start?.c0 ?? target!.col
    const dataRows = rows ?? [[plain]]
    const change = fillGrid(src, grid, r, c, dataRows)
    if (!change) return renderStats('区域过大或表格列数不规则，已保留原表格')
    const width = dataRows.reduce((n, row) => Math.max(n, row.length), 0)
    const addRows = Math.max(0, r + dataRows.length - grid.rows.length)
    const addCols = Math.max(0, c + width - grid.rows[0].cells.length)
    let filled = 0
    dataRows.forEach((row, y) => row.forEach((value, x) => {
      const old = gridCell(src, grid, r + y, c + x)
      if (old && old.end > old.start && src.slice(old.start, old.end) !== cellText(value)) filled++
    }))
    if (filled || addRows || addCols) {
      const owner = cur(), index = editorState.activeBlock
      const visit = editorState.historyVisit
      const revision = owner?.rev
      const changes = [filled && '覆盖 ' + filled + ' 个有内容的单元格',
        addRows && '新增 ' + addRows + ' 行', addCols && '新增 ' + addCols + ' 列'].filter(Boolean)
      const message = '从第 ' + (r + 1) + ' 行第 ' + (c + 1) + ' 列粘贴 ' + dataRows.length +
        ' 行 × ' + width + ' 列，将' + changes.join('、') + '。可一次撤销。'
      void askInApp(message, '确认粘贴').then(ok => {
        if (!ok) return
        if (cur() !== owner || owner?.rev !== revision || editorState.historyVisit !== visit ||
            !activeTable() || editorState.activeBlock !== index || proxy.ta.value !== src) {
          renderStats('表格或插入位置已变化，请重新粘贴')
          return
        }
        setCell(change)
      })
    } else setCell(change)
    return
  }
  if (!target || b > grid.rows[target.row].cells[target.col].end) return
  const text = cellText(plain)
  setCell({ value: src.slice(0, a) + text + src.slice(b), at: a + text.length })
}

function removeCellContent(dir: -1 | 1) {
  const src = proxy.ta.value
  const grid = markdownGrid(src)
  if (!grid) return
  const range = selectedCells()
  if (range) return clearCells(grid, range)
  const [a, b] = selectedOffsets()
  const cell = locateCell(src, grid, a)
  if (!cell || b > grid.rows[cell.row].cells[cell.col].end) return
  setCell(deleteCellText(src, cell, a, b, dir))
}

function arrowInCell(e: KeyboardEvent) {
  const src = proxy.ta.value
  const grid = markdownGrid(src)
  const [a, b] = selectedOffsets()
  if (!grid || (a !== b && !e.shiftKey)) return false
  const pos = proxy.ta.selectionDirection === 'backward' ? a : b
  const cell = locateCell(src, grid, pos)
  if (!cell) return false
  const { row, col, start, end } = cell
  const left = e.key === 'ArrowLeft'
  if (!e.shiftKey && (e.key === 'Home' || e.key === 'End' ||
      (e.metaKey && (left || e.key === 'ArrowRight')))) {
    setCell({ value: src, at: left || e.key === 'Home' ? start : end })
    return true
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  if (left || e.key === 'ArrowRight') {
    if (left ? pos > start : pos < end) {
      const atom = cellAtom(src, cell, pos, left ? -1 : 1)
      if (!atom) return false
      const to = left ? atom.start : atom.end
      if (e.shiftKey) {
        const anchor = pos === a ? b : a
        proxy.ta.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? 'backward' : 'forward')
      } else setCell({ value: src, at: to })
      return true
    }
    if (e.shiftKey) return true
    const dest = gridCell(src, grid, row, col + (left ? -1 : 1)) ??
      (left ? gridCell(src, grid, row - 1, (grid.rows[row - 1]?.cells.length ?? 0) - 1)
        : gridCell(src, grid, row + 1, 0))
    if (dest) setCell({ value: src, at: left ? dest.end : dest.start })
    return true
  }
  return false
}

/** 代理 textarea 的默认删除会把表格分隔行当作普通文字。先在编辑区截住格内操作。 */
export function wireTableInput() {
  wireTableControls(applyAxisEdit)
  const ta = proxy.ta
  ta.addEventListener('paste', pasteCells)
  // macOS 的编辑菜单和部分 WebView 直接发送 copy/cut，没有对应 keydown。
  const nativeCopy = (event: ClipboardEvent) => {
    const data = event.clipboardData
    const cells = data && copyCellRange()
    if (!cells || !event.cancelable) return
    data.setData('text/plain', cells.plain)
    data.setData('text/html', cells.html)
    event.preventDefault()
    if (event.type === 'cut') clearCopiedCells(cells.range)
  }
  ta.addEventListener('copy', nativeCopy)
  ta.addEventListener('cut', nativeCopy)
  ta.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || !activeTable()) return
    const range = selectedCells()
    if (e.key === 'Backspace' || e.key === 'Delete') {
      removeCellContent(e.key === 'Backspace' ? -1 : 1)
    } else if (e.key === 'Escape' && range) {
      clearCellRange()
      drawCaret()
    } else if (range && !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key === 'Dead')) {
      // 矩形不是单格的文字选区，直接键入不应覆盖或追加到拖动起点。
      explainCellSelection()
    } else {
      if (e.key === 'Tab' && tableState.cellRange) clearCellRange()
      if (range && !e.metaKey && !e.ctrlKey && !e.altKey && /^(Arrow|Home|End|Enter|Page)/.test(e.key)) clearCellRange()
      if (!['Home','End','ArrowLeft','ArrowRight'].includes(e.key) || !arrowInCell(e)) return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }, true)
  ta.addEventListener('beforeinput', e => {
    if (!e.cancelable || e.isComposing || !activeTable()) return
    if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
      removeCellContent(e.inputType === 'deleteContentBackward' ? -1 : 1)
    } else if (e.inputType === 'insertText' && selectedCells()) {
      explainCellSelection()
    } else if (e.inputType === 'insertText' && e.data === '|') {
      const [a, b] = selectedOffsets()
      const src = ta.value
      const grid = markdownGrid(src)
      const cell = grid && locateCell(src, grid, a)
      if (cell && b <= grid.rows[cell.row].cells[cell.col].end) {
        const text = cellText('|')
        setCell({ value: src.slice(0, a) + text + src.slice(b), at: a + text.length })
      }
    } else return
    e.preventDefault()
    e.stopImmediatePropagation()
  }, true)
}
