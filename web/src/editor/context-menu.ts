import { createContextMenu, type ContextMenuItem, askText } from '../ui'
import { replaceImageFile } from './images'
import { mutateBlock, tableState, paintCellRange } from './tables'
import {
  withImageAlt,
  withImageWidth,
  isTable,
  isHtmlTable,
  tableAlign,
  tableAddRow,
  tableCellStartAtIndex,
  tableRowCount,
  tableInsertColAt,
  tableInsertColTarget,
  tableCellStart,
  tableDeleteRowAt,
  tableMerge,
} from '../markup-edit'
import { editorState } from './session'
import { renderStats } from '../app/status'
import { readOnly } from './modes'
import { tableCellGridPos } from '../table-dom'
import { selectAroundCaret, runInline } from './formatting'
import { openWikilink } from './media'
import { openUrl } from '@tauri-apps/plugin-opener'
import { hasEditorSelection } from './focus'
import { INLINE_ITEMS } from './commands'
import { shortcutLabel } from '../shortcuts'
import { BLOCK_COMMANDS } from '../paragraph'
import { runBlockCommand } from './paragraphs'
import { copyRendered, copyMarkdown } from './clipboard'
import { doUndo, doRedo } from './history'
import { openSearch } from './search'
import { doSave } from '../documents/save'

/** 右键菜单打开时现组：链接、有选区时的行内格式、块类型。 */
export const ctxMenu = createContextMenu([])

export function showEditorContextMenu(x: number, y: number, target: HTMLElement): void {
  const items: ContextMenuItem[] = []
  const img = target.closest?.('img') as HTMLImageElement | null
  const blk = target.closest?.('.blk') as HTMLElement | null
  const index = Number(blk?.dataset.index)
  if (img && Number.isFinite(index)) {
    const url = img.dataset.rel || img.getAttribute('src') || ''
    items.push({
      label: '替换',
      onPick: () => replaceImageFile(index, url),
    })
    items.push({
      label: '写图注',
      onPick: () => {
        void askText('图注会写进图片的说明', img.alt || '', '写入').then((alt) => {
          if (alt == null) return
          void mutateBlock(index, (src) => withImageAlt(src, url, alt))
        })
      },
    })
    for (const [label, w] of [
      ['小', 240],
      ['中', 480],
      ['大', 720],
    ] as const) {
      items.push({
        label,
        onPick: () => void mutateBlock(index, (src) => withImageWidth(src, url, w)),
      })
    }
    items.push({ sep: true })
  }
  const table = target.closest?.('table') as HTMLTableElement | null
  if (table && Number.isFinite(index)) {
    const blockSrc = index === editorState.activeBlock ? editorState.activeRaw : ''
    if (!isTable(blockSrc) && !isHtmlTable(blockSrc)) {
      items.push({
        label: '该表格暂不支持编辑',
        onPick: () => renderStats('该表格暂不支持编辑'),
      })
      items.push({ sep: true })
    } else if (readOnly) {
      // 只读：不提供表格编辑项（也不让拖宽/合并改 DOM）。
      items.push({ label: '只读模式：不能修改表格', onPick: () => renderStats('只读模式：不能修改表格') })
      items.push({ sep: true })
    } else {
      // 用右键点到的真实单元格定位；嵌套表按最近的 <table> 及其在块内的 DOM 序号取目标表。
      const cell = target.closest?.('td,th') as HTMLTableCellElement | null
      const cellInTable = cell && cell.closest('table') === table ? cell : null
      const tableKind = table.dataset.tableKind || (isHtmlTable(editorState.activeRaw) ? 'html' : 'md')
      const htmlTable = tableKind === 'html'
      const blkEl = table.closest('.blk') as HTMLElement | null
      const domTables = blkEl ? Array.from(blkEl.querySelectorAll('table')) : []
      const tableIndex = Math.max(0, domTables.indexOf(table))
      let clickedRow = -1
      let clickedCol = -1
      if (cellInTable) {
        if (htmlTable) {
          // 合并后的 HTML 表：colspan/rowspan 会移位，按视觉网格取行与列尾；新列插在列尾之后。
          const pos = tableCellGridPos(table, cellInTable)
          clickedRow = pos.row
          clickedCol = pos.col + pos.colspan - 1
        } else {
          clickedRow =
            cellInTable.parentElement instanceof HTMLTableRowElement ? cellInTable.parentElement.rowIndex : -1
          clickedCol = cellInTable.cellIndex
        }
      }
      if (!htmlTable) {
        // 合并后的 HTML 表对齐降级为安全 no-op（菜单隐藏）；Markdown 表照旧。
        items.push({
          label: '左对齐',
          onPick: () => void mutateBlock(index, (src) => tableAlign(src, 'left', tableIndex)),
        })
        items.push({
          label: '居中',
          onPick: () => void mutateBlock(index, (src) => tableAlign(src, 'center', tableIndex)),
        })
        items.push({
          label: '右对齐',
          onPick: () => void mutateBlock(index, (src) => tableAlign(src, 'right', tableIndex)),
        })
      }
      items.push({
        label: '下方加一行',
        onPick: () =>
          void mutateBlock(
            index,
            (src) => tableAddRow(src, tableIndex),
            (next) => tableCellStartAtIndex(next, tableRowCount(next, tableIndex) - 1, 0, tableIndex),
          ),
      })
      items.push({
        label: '右侧加一列',
        onPick: () =>
          void mutateBlock(
            index,
            (src) => tableInsertColAt(src, clickedCol >= 0 ? clickedCol : 0, tableIndex),
            (next) => {
              // 新格落点 = tableInsertColTarget 的视觉列（colspan 内部会挪到跨列格之后，F-09）；
              // 按视觉列查新格，不再用 DOM 子格序号 +1（跨列时会指到旧格）。
              const target = tableInsertColTarget(next, clickedCol >= 0 ? clickedCol : 0, tableIndex)
              const at = tableCellStart(next, Math.max(0, clickedRow), target, tableIndex)
              return at ?? tableCellStartAtIndex(next, 0, 0, tableIndex)
            },
          ),
      })
      if (clickedRow > 0) {
        items.push({
          label: '删除此行',
          onPick: () =>
            void mutateBlock(
              index,
              (src) => tableDeleteRowAt(src, clickedRow, tableIndex),
              (next) =>
                tableCellStartAtIndex(
                  next,
                  Math.min(clickedRow, Math.max(0, tableRowCount(next, tableIndex) - 1)),
                  0,
                  tableIndex,
                ),
            ),
        })
      }
      if (
        !htmlTable &&
        tableState.cellRange &&
        tableState.cellRange.table === table &&
        (tableState.cellRange.r0 !== tableState.cellRange.r1 || tableState.cellRange.c0 !== tableState.cellRange.c1)
      ) {
        const range = tableState.cellRange
        const top = Math.min(range.r0, range.r1)
        const left = Math.min(range.c0, range.c1)
        items.push({
          label: '合并单元格',
          onPick: () => {
            void mutateBlock(
              index,
              (src) => tableMerge(src, range.r0, range.c0, range.r1, range.c1, tableIndex),
              (next) => tableCellStart(next, top, left, tableIndex),
            )
            tableState.cellRange = null
            paintCellRange(table)
          },
        })
      }
      items.push({ sep: true })
    }
  }
  const wiki = target.closest?.('a.md-wikilink') as HTMLAnchorElement | null
  const link = !wiki ? (target.closest?.('a[href]') as HTMLAnchorElement | null) : null
  if (wiki) {
    const title = wiki.dataset.wiki || wiki.textContent || ''
    items.push({ label: '编辑双链', onPick: () => selectAroundCaret(/\[\[[^\]]+\]\]/) })
    items.push({ label: '打开笔记', onPick: () => void openWikilink(title) })
    items.push({ sep: true })
  } else if (link) {
    const href = link.getAttribute('href') ?? ''
    if (/^(https?:|mailto:)/i.test(href)) {
      items.push({ label: '编辑链接', onPick: () => void runInline('link') })
      items.push({ label: '打开链接', onPick: () => void openUrl(href) })
      items.push({ sep: true })
    }
  }
  if (hasEditorSelection()) {
    for (const c of INLINE_ITEMS) {
      items.push({
        label: c.label,
        hint: c.accel ? shortcutLabel(c.accel) : undefined,
        onPick: () => void runInline(c.cmd),
      })
    }
    items.push({ sep: true })
  }
  for (const c of BLOCK_COMMANDS) {
    items.push({
      label: c.label,
      hint: c.accel ? shortcutLabel(c.accel) : undefined,
      onPick: () => void runBlockCommand(c.cmd),
    })
  }
  items.push({ sep: true })
  items.push({ label: '复制', onPick: () => void copyRendered() })
  items.push({
    label: '复制为 Markdown',
    hint: shortcutLabel('CmdOrCtrl+Shift+C'),
    onPick: () => void copyMarkdown(),
  })
  items.push({ label: '撤销', onPick: () => void doUndo() })
  items.push({ label: '重做', onPick: () => void doRedo() })
  items.push({ label: '查找', onPick: () => void openSearch() })
  items.push({ label: '保存', onPick: () => void doSave() })
  ctxMenu.setItems(items)
  ctxMenu.show(x, y)
}
