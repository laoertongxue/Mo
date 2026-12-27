import { indentSelection } from './indent'
import { applyEdit, placeProxySel, syncSourceView } from './actions'
import { blockMeta, sourceOf } from './block-source'
import { editorState, enqueueTabEdit, srcModeOn } from './session'
import { askInApp } from '../ui/dialogs'
import { columnWidthChange, rewritePrompts, type BlockRewrite, type RewriteNotice } from './markdown-compatibility'
import { trackWidthDrag } from './width-drag'
import { readOnly } from './modes'
import {
  isTable,
  isHtmlTable,
  tableTargetAt,
  tableNav,
  tableAddRow,
  tableCellStartAtIndex,
  tableRowCount,
  htmlTableInfos,
  tableIndexAt,
  tableDataIndex,
  tableCaretCell,
} from '../markup-edit'
import { tid, docState, tabs, cur } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { drawCaret } from './caret'
import { tableCellGridPos, cellAt } from '../table-dom'
import { content } from '../app/dom'

export function handleListTab(shift: boolean): boolean {
  if (editorState.viewMode === 'source' || readOnly || editorState.wholeDoc || editorState.activeBlock < 0) return false
  const change = indentSelection(editorState.activeRaw, editorState.caretRaw, editorState.caretRaw, shift)
  if (!change) return false
  const next = change.value
  if (next === editorState.activeRaw) return true
  let i = 0
  while (i < editorState.activeRaw.length && i < next.length && editorState.activeRaw[i] === next[i]) i++
  let tail = 0
  while (
    tail < editorState.activeRaw.length - i &&
    tail < next.length - i &&
    editorState.activeRaw[editorState.activeRaw.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail++
  }
  const oldEnd = editorState.activeRaw.length - tail
  const inserted = next.slice(i, next.length - tail)
  const want = change.start
  const tab = tid()
  const index = editorState.activeBlock
  const meta = blockMeta(tab, index)
  if (!meta) return true
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start + i,
      end: meta.u16_start + oldEnd,
      text: inserted,
    })
    applyEdit(out, false, tab)
    if (tab !== docState.curId) return
    editorState.caretRaw = Math.min(want, editorState.activeRaw.length)
    const t = tabs.find((x) => x.id === tab)
    if (t) t.caretRaw = editorState.caretRaw
    placeProxySel(editorState.activeRaw, editorState.caretRaw, editorState.caretRaw)
  })
  return true
}

export function handleTableTab(shift: boolean): boolean {
  if (editorState.viewMode === 'source' || readOnly || editorState.wholeDoc || editorState.activeBlock < 0) return false
  if (!isTable(editorState.activeRaw) && !isHtmlTable(editorState.activeRaw)) return false
  const ti = tableTargetAt(editorState.activeRaw, editorState.caretRaw)
  const at = tableNav(editorState.activeRaw, editorState.caretRaw, shift ? -1 : 1)
  if (at === 'add') {
    // 末格 Tab：加行后把光标放到目标表新行第一格内容起点（不能留在块尾/尾 | 之外）。
    void mutateBlock(
      editorState.activeBlock,
      (src) => tableAddRow(src, ti),
      (next) => tableCellStartAtIndex(next, tableRowCount(next, ti) - 1, 0, ti),
    )
    return true
  }
  if (typeof at === 'number') {
    editorState.caretRaw = at
    const t = cur()
    if (t) t.caretRaw = at
    placeProxySel(editorState.activeRaw, at, at)
    drawCaret()
    return true
  }
  // 首格 Shift+Tab：吞掉按键（调用方 preventDefault），留在编辑器内，不能把焦点 Tab 出去。
  return true
}

// 每个窗口、每种改写仅在成功落地后记一次。取消、无变化、过时目标都不消耗首次提示。
const confirmedRewrites = new Set<RewriteNotice>()

/**
 * 整块替换。`caret` 可选：根据替换后的块源码算出新光标位置（表格加行/加列/删行/合并用），
 * 在编辑落地后设置并重画，避免默认落到块尾（尾 `|` 之外）。
 */
export function mutateBlock(
  index: number,
  map: (src: string) => string | BlockRewrite,
  caret?: (next: string) => number | null,
  tab: string = tid(),
  target?: HTMLElement,
): Promise<void> {
  if (readOnly) return Promise.resolve()
  const owner = cur()
  const path = owner?.path
  const visit = editorState.historyVisit
  const current = () => !readOnly && (!target || (
    tab === tid() && owner === cur() && owner?.path === path && visit === editorState.historyVisit &&
    target.isConnected && Number(target.closest<HTMLElement>('.blk')?.dataset.index) === index
  ))
  const job = enqueueTabEdit(tab, async () => {
    if (!current()) return
    const rev = owner?.rev
    const src = await sourceOf(index, tab)
    if (src == null || !current() || (target && owner?.rev !== rev)) return
    const result = map(src)
    const { text: next, notice } = typeof result === 'string' ? { text: result } : result
    if (next === src) return
    if (notice && !confirmedRewrites.has(notice)) {
      const { message, action } = rewritePrompts[notice]
      if (!await askInApp(message, action)) return
      // 对话框打开期间可能切换文档、重挂该块，或进入只读。
      if (!current()) return
      const latest = await sourceOf(index, tab)
      if (!current() || owner?.rev !== rev || latest !== src) return
    }
    const meta = blockMeta(tab, index)
    if (!meta) return
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start,
      end: meta.u16_start + src.length,
      text: next,
      merge: false,
    })
    applyEdit(out, false, tab)
    if (notice) confirmedRewrites.add(notice)
    if (notice === 'merge' && tableState.cellRange?.table === target) clearCellRange()
    if (target && srcModeOn) await syncSourceView(tab)
    if (tab !== docState.curId || index !== editorState.activeBlock || !caret) return
    const want = caret(editorState.activeRaw)
    if (want == null) return
    const at = Math.max(0, Math.min(want, editorState.activeRaw.length))
    editorState.caretRaw = at
    const t = tabs.find((x) => x.id === tab)
    if (t) t.caretRaw = at
    placeProxySel(editorState.activeRaw, at, at)
  })
  editorState.lastEdit = job
  return job
}

/** 把旧光标经一次块内改写映射到新源码：公共前缀之前不动，落在编辑后的尾部按长度差平移，其余夹在原位。 */
function mapCaretOffset(prev: string, next: string, at: number): number {
  const lim = Math.min(prev.length, next.length)
  let prefix = 0
  while (prefix < lim && prev[prefix] === next[prefix]) prefix++
  if (at <= prefix) return Math.max(0, Math.min(next.length, at))
  // 编辑点之后若只有一处插入/替换（如 openEnd 处插 colgroup、表尾换注释）：用 prev 编辑点后的探针在 next 里找落点。
  const probe = prev.slice(prefix, Math.min(prev.length, prefix + 24))
  if (probe) {
    const hit = next.indexOf(probe, prefix)
    if (hit > prefix) return Math.max(0, Math.min(next.length, at + hit - prefix))
  }
  // 尾部替换/追加：落在编辑后的尾部按长度差平移，其余夹在原位。
  let suffix = 0
  while (suffix < lim - prefix && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++
  const delta = next.length - prev.length
  if (at >= prev.length - suffix) return Math.max(0, Math.min(next.length, at + delta))
  return Math.max(0, Math.min(next.length, at))
}

const wiredTables = new WeakSet<HTMLTableElement>()

export function wireTable(el: HTMLElement, index: number, src: string): void {
  // 只读不挂列宽手柄/框选监听；容器表（引用/列表）与多/嵌套表逐表接线。
  if (readOnly || (!isTable(src) && !isHtmlTable(src))) return
  const infos = htmlTableInfos(src)
  const tables = infos.length ? Array.from(el.querySelectorAll('table')) : [el.querySelector('table')]
  if (tableState.cellRange && !tableState.cellRange.table.isConnected) tableState.cellRange = null
  tables.forEach((table, tableIndex) => {
    if (table) wireOneTable(index, table, tableIndex, src)
  })
}

function wireOneTable(index: number, table: HTMLTableElement, tableIndex: number, src: string): void {
  // 接线标记挂在每次重渲染都会重建的 <table> 上（不是跨 innerHTML 存活的 .blk）：
  // patchBlocks/refreshMounted 换掉 innerHTML 后新表是新对象 → 一定重新绑手柄与选区监听。
  if (wiredTables.has(table)) return
  wiredTables.add(table)
  table.dataset.tableKind = isHtmlTable(src) ? 'html' : 'md'
  table.dataset.tableIndex = String(tableIndex)
  // spliceBlocks 只平移 .blk 的 data-index：事件发生时现读，不能用挂载时捕获的 index。
  const liveIndex = (): number => {
    const n = Number((table.closest('.blk') as HTMLElement | null)?.dataset.index ?? index)
    return Number.isFinite(n) ? n : index
  }
  const row = table.rows[0]
  if (!row) return
  ;[...row.children].forEach((cell) => {
    if (!(cell instanceof HTMLElement)) return
    const pos = cell instanceof HTMLTableCellElement ? tableCellGridPos(table, cell) : null
    const col = pos ? pos.col + pos.colspan - 1 : [...row.children].indexOf(cell)
    const grip = document.createElement('div')
    grip.className = 'col-resize'
    grip.addEventListener('pointerdown', (e) => {
      if (readOnly) return
      const tab = tid()
      // 拖列宽后整块重写会把光标默认甩到块尾；活动表保留原光标（按编辑位置映射）。
      const idx = liveIndex()
      const keepCaret = idx === editorState.activeBlock ? editorState.caretRaw : -1
      const prevSrc = idx === editorState.activeBlock ? editorState.activeRaw : ''
      trackWidthDrag(e, cell, 48, 1200, w => {
        if (readOnly || tab !== tid()) return
        void mutateBlock(
          liveIndex(),
          (src) => columnWidthChange(src, col, w, tableIndex),
          keepCaret >= 0 ? (next) => mapCaretOffset(prevSrc, next, keepCaret) : undefined,
          tab,
          table,
        )
      })
    })
    cell.appendChild(grip)
  })
  table.addEventListener('pointerdown', (e) => {
    if (readOnly) return
    if ((e.target as HTMLElement).closest('.col-resize')) return
    // 右键 pointerdown 不清掉已框选的 cellRange（右键菜单还要拿它合并）；未选区在 contextmenu 里重置。
    if (e.button !== 0) return
    const hit = cellAt(table, e.target as Element)
    if (!hit) return
    if (e.shiftKey && tableState.cellRange?.table === table) {
      tableState.cellRange = {
        index: liveIndex(),
        table,
        r0: tableState.cellRange.r0,
        c0: tableState.cellRange.c0,
        r1: hit.r,
        c1: hit.c,
      }
    } else {
      tableState.cellRange = { index: liveIndex(), table, r0: hit.r, c0: hit.c, r1: hit.r, c1: hit.c }
    }
    paintCellRange(table)
  })
  table.addEventListener('pointerover', (e) => {
    if (readOnly || (e.buttons & 1) === 0 || tableState.cellRange?.table !== table) return
    const hit = cellAt(table, e.target as Element)
    if (!hit) return
    tableState.cellRange = {
      index: liveIndex(),
      table,
      r0: tableState.cellRange.r0,
      c0: tableState.cellRange.c0,
      r1: hit.r,
      c1: hit.c,
    }
    paintCellRange(table)
  })
}

export const tableState = {
  cellRange: null as { index: number; table: HTMLTableElement; r0: number; c0: number; r1: number; c1: number } | null,
}

function clearRangeMarks(): void {
  content.querySelectorAll('td.md-cell-range, th.md-cell-range').forEach((n) => n.classList.remove('md-cell-range'))
}

export function clearCellRange(): void {
  tableState.cellRange = null
  clearRangeMarks()
}

export function paintCellRange(table: HTMLTableElement): void {
  clearRangeMarks()
  if (!tableState.cellRange || tableState.cellRange.table !== table) return
  const top = Math.min(tableState.cellRange.r0, tableState.cellRange.r1)
  const bottom = Math.max(tableState.cellRange.r0, tableState.cellRange.r1)
  const left = Math.min(tableState.cellRange.c0, tableState.cellRange.c1)
  const right = Math.max(tableState.cellRange.c0, tableState.cellRange.c1)
  ;[...table.rows].forEach((row, r) => {
    if (r < top || r > bottom) return
    ;[...row.children].forEach((cell, c) => {
      if (c >= left && c <= right) cell.classList.add('md-cell-range')
    })
  })
}

export function paintTableCell(): void {
  content.querySelectorAll('td.md-cell, th.md-cell').forEach((n) => n.classList.remove('md-cell'))
  if (editorState.wholeDoc || editorState.activeBlock < 0) return
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  if (!blk) return
  if (isTable(editorState.activeRaw)) {
    const ti = Math.max(0, tableIndexAt(editorState.activeRaw, editorState.caretRaw))
    const i = tableDataIndex(editorState.activeRaw, editorState.caretRaw, ti)
    if (i < 0) return
    const table = blk.querySelectorAll('table')[ti]
    if (!table) return
    // 只数目标表自己的直接格（容器/多区域/嵌套都不串）。
    const cells = [...table.rows].flatMap((r) =>
      [...r.children].filter((c): c is HTMLTableCellElement => c instanceof HTMLTableCellElement),
    )
    cells[i]?.classList.add('md-cell')
    return
  }
  if (!isHtmlTable(editorState.activeRaw)) return
  const ti = Math.max(0, tableIndexAt(editorState.activeRaw, editorState.caretRaw))
  const pos = tableCaretCell(editorState.activeRaw, editorState.caretRaw, ti)
  if (!pos) return
  const table = blk.querySelectorAll('table')[ti]
  if (!table) return
  const rows = [...table.rows]
  let n = 0
  for (let r = 0; r < pos.row && r < rows.length; r++) n += rows[r]!.children.length
  n += pos.cell
  // 只数该表自己的直接格：嵌套表的格不算进外层序号。
  const cells = rows.flatMap((r) =>
    [...r.children].filter((c): c is HTMLTableCellElement => c instanceof HTMLTableCellElement),
  )
  cells[n]?.classList.add('md-cell')
}
