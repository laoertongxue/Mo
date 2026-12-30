import { lazyPanel } from '../ui/lazy-panel'
import { createContextMenu, type ContextMenuItem, askText } from '../ui'
import { editImage, changeImagePath, resetImageWidth } from './image-tools'
import { imageWidthChange } from './markdown-compatibility'
import { alignColumns, insertTableRow } from './table-tools'
import { tid } from '../documents/session'
import { replaceImageFile, imageOccurrence, copyImagePath } from './images'
import { mutateBlock, tableState } from './tables'
import {
  withImageAlt,
  isTable,
  isHtmlTable,
  tableAlign,
  sizeTableColumns, addsWidthComment,
  tableAddRow,
  tableCellStartAtIndex,
  tableRowCount,
  tableInsertColAt,
  tableInsertColTarget,
  tableCellStart,
  tableDeleteRowAt,
  tableDeleteColAt,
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
export const ctxMenu = lazyPanel(() => createContextMenu([]))

export function showEditorContextMenu(x: number, y: number, target: HTMLElement): void {
  const items: ContextMenuItem[] = []
  const img = target.closest?.('img') as HTMLImageElement | null
  const blk = target.closest?.('.blk') as HTMLElement | null
  const index = Number(blk?.dataset.index)
  if (img && Number.isFinite(index)) {
    const url = img.dataset.rel || img.getAttribute('src') || ''
    const tab = tid()
    const occurrence = imageOccurrence(img, url)
    if (!readOnly && url && (typeof occurrence !== 'number' || occurrence >= 0)) {
      const update = (edit: (token: string) => string) =>
        !readOnly && tab === tid() && img.isConnected && mutateBlock(index, (src) => editImage(src, url, occurrence, edit), undefined, tab)
      const current = Math.round(img.getBoundingClientRect().width)
      const resize = (width: number) => {
        if (readOnly || tab !== tid() || !img.isConnected || width === current) return
        void mutateBlock(index, src => imageWidthChange(src, url, occurrence, width), undefined, tab, img)
      }
      items.push({ label: '替换图片…', onPick: () => replaceImageFile(index, url, occurrence) })
      items.push({
        label: img.alt ? '编辑图注…' : '写图注…',
        onPick: async () => {
          const alt = await askText('图片说明（留空可清除图注）', img.alt, '保存')
          if (alt != null && alt !== img.alt) await update((token) => withImageAlt(token, '', alt))
        },
      })
      for (const width of [240, 480, 720]) {
        items.push({ label: `宽度 ${width} px`, onPick: () => resize(width) })
      }
      items.push({
        label: '自定义宽度…', hint: `${current} px`,
        onPick: async () => {
          const value = await askText('图片宽度（32–1600 px）', String(current), '应用')
          if (value == null) return
          const width = Number(value)
          if (!Number.isInteger(width) || width < 32 || width > 1600) return renderStats('请输入 32–1600 之间的整数')
          resize(width)
        },
      })
      if (img.style.width || img.hasAttribute('width')) {
        items.push({ label: '恢复原始宽度', onPick: () => void update(resetImageWidth) })
      }
      items.push({
        label: '修改图片路径…',
        onPick: async () => {
          const path = (await askText('图片路径或网址', url, '应用'))?.trim()
          if (!path || path === url) return
          if (/[<>"'\r\n]/.test(path)) return renderStats('图片路径包含无效字符')
          await update((token) => changeImagePath(token, path))
        },
      })
    }
    if (url) items.push({ label: '复制图片路径', onPick: () => void copyImagePath(url) })
    if (items.length) items.push({ sep: true })
  }
  const table = target.closest?.('table') as HTMLTableElement | null
  if (table && Number.isFinite(index)) {
    const tableItems: ContextMenuItem[] = []
    const blockSrc = index === editorState.activeBlock ? editorState.activeRaw : ''
    if (!isTable(blockSrc) && !isHtmlTable(blockSrc)) {
      tableItems.push({
        label: '该表格暂不支持编辑',
        onPick: () => renderStats('该表格暂不支持编辑'),
      })
    } else if (readOnly) {
      // 只读：不提供表格编辑项（也不让拖宽/合并改 DOM）。
      tableItems.push({ label: '只读模式：不能修改表格', onPick: () => renderStats('只读模式：不能修改表格') })
    } else {
      // 用右键点到的真实单元格定位；嵌套表按最近的 <table> 及其在块内的 DOM 序号取目标表。
      const cell = target.closest?.('td,th') as HTMLTableCellElement | null
      const cellInTable = cell && cell.closest('table') === table ? cell : null
      const tableKind = table.dataset.tableKind || (isHtmlTable(editorState.activeRaw) ? 'html' : 'md')
      const htmlTable = tableKind === 'html'
      const blkEl = table.closest('.blk') as HTMLElement | null
      const domTables = blkEl ? Array.from(blkEl.querySelectorAll('table')) : []
      const tableIndex = Math.max(0, domTables.indexOf(table))
      const tab = tid()
      const merge = (range: { r0: number; c0: number; r1: number; c1: number }) => {
        if (range.r0 === range.r1 && range.c0 === range.c1) return
        const top = Math.min(range.r0, range.r1)
        const left = Math.min(range.c0, range.c1)
        void mutateBlock(
          index,
          (src) => ({ text: tableMerge(src, range.r0, range.c0, range.r1, range.c1, tableIndex), notice: 'merge' }),
          (next) => tableCellStart(next, top, left, tableIndex),
          tab,
          table,
        )
      }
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
      const rangeHere = tableState.cellRange
      const selected = rangeHere?.table === table &&
        clickedRow >= Math.min(rangeHere.r0, rangeHere.r1) && clickedRow <= Math.max(rangeHere.r0, rangeHere.r1) &&
        clickedCol >= Math.min(rangeHere.c0, rangeHere.c1) && clickedCol <= Math.max(rangeHere.c0, rangeHere.c1)
      const row = htmlTable || clickedRow < 0 ? null : clickedRow + 1
      tableItems.push({
        label: row == null ? '表尾加一行' : '下方加一行',
        onPick: () =>
          void mutateBlock(
            index,
            (src) => row == null ? tableAddRow(src, tableIndex) : insertTableRow(src, row, tableIndex),
            (next) => tableCellStartAtIndex(next, row ?? (tableRowCount(next, tableIndex) - 1), 0, tableIndex),
          ),
      })
      tableItems.push({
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
      if (!htmlTable) {
        const left = selected ? Math.min(rangeHere.c0, rangeHere.c1) : clickedCol
        const right = selected ? Math.max(rangeHere.c0, rangeHere.c1) : clickedCol
        const aligns = [['左对齐', 'left'], ['居中', 'center'], ['右对齐', 'right']] as const
        if (left >= 0) {
          for (const [label, align] of aligns) {
            tableItems.push({
              label: (left === right ? '本列' : '选中列') + label,
              onPick: () => void mutateBlock(index, (src) => alignColumns(src, tableIndex, left, right, align),
                (next) => tableCellStart(next, clickedRow, clickedCol, tableIndex)),
            })
          }
          if (!selected || (rangeHere.r0 === rangeHere.r1 && rangeHere.c0 === rangeHere.c1)) {
            const adjacent = (r1: number, c1: number) => merge({ r0: clickedRow, c0: clickedCol, r1, c1 })
            if (cellInTable?.nextElementSibling) tableItems.push({ label: '向右合并', hint: '转 HTML', onPick: () => adjacent(clickedRow, clickedCol + 1) })
            if (table.rows[clickedRow + 1]?.cells[clickedCol]) tableItems.push({ label: '向下合并', hint: '转 HTML', onPick: () => adjacent(clickedRow + 1, clickedCol) })
          }
        }
        if (clickedRow > 0) tableItems.push({
          label: '上方加一行',
          onPick: () => void mutateBlock(index, (src) => insertTableRow(src, clickedRow, tableIndex),
            (next) => tableCellStart(next, clickedRow, 0, tableIndex)),
        })
        tableItems.push({
          label: '列宽',
          children: ['按内容分配', '恢复等宽'].map((label, i) => ({
            label,
            onPick: () => void mutateBlock(index, src => ({
              text: sizeTableColumns(src, tableIndex, table.clientWidth, i === 1),
              notice: !i && addsWidthComment(src, tableIndex) ? 'columns' : undefined,
            }), next => tableCellStart(next, Math.max(0, clickedRow), Math.max(0, clickedCol), tableIndex), tab, table),
          })),
        })
        tableItems.push({
          label: '整表对齐',
          children: aligns.map(([label, align]) => ({
            label: '整表' + label,
            onPick: () => void mutateBlock(index, (src) => tableAlign(src, align, tableIndex)),
          })),
        })
      }
      if (clickedRow > 0) {
        tableItems.push({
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
      if (!htmlTable && clickedCol >= 0 && table.rows[0]?.cells.length > 1) {
        const nextCol = Math.min(clickedCol, table.rows[0].cells.length - 2)
        tableItems.push({
          label: '删除此列',
          onPick: () => void mutateBlock(index, src => tableDeleteColAt(src, clickedCol, tableIndex),
            next => tableCellStart(next, clickedRow, nextCol, tableIndex)),
        })
      }
      if (
        !htmlTable &&
        tableState.cellRange &&
        selected &&
        (tableState.cellRange.r0 !== tableState.cellRange.r1 || tableState.cellRange.c0 !== tableState.cellRange.c1)
      ) {
        const range = tableState.cellRange
        tableItems.unshift({
          label: '合并单元格', hint: '转 HTML',
          onPick: () => merge(range),
        })
      }
    }
    if (img && items.length) items.push({ label: '表格操作', children: tableItems })
    else items.push(...tableItems)
    items.push({ sep: true })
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
  const general: ContextMenuItem[] = img || table ? [] : items
  general.push({ label: '复制', onPick: () => void copyRendered() })
  general.push({
    label: '复制为 Markdown',
    hint: shortcutLabel('CmdOrCtrl+Shift+C'),
    onPick: () => void copyMarkdown(),
  })
  if (hasEditorSelection() && !readOnly) {
    general.push({
      label: '文字格式',
      children: INLINE_ITEMS.map(c => ({
        label: c.label,
        hint: c.accel ? shortcutLabel(c.accel) : undefined,
        onPick: () => void runInline(c.cmd),
      })),
    })
  }
  if (!readOnly) {
    general.push({
      label: '段落格式',
      children: BLOCK_COMMANDS.map(c => ({
        label: c.label,
        hint: c.accel ? shortcutLabel(c.accel) : undefined,
        onPick: () => void runBlockCommand(c.cmd),
      })),
    })
  }
  general.push({ sep: true })
  general.push({ label: '撤销', onPick: () => void doUndo() })
  general.push({ label: '重做', onPick: () => void doRedo() })
  general.push({ label: '查找', onPick: () => void openSearch() })
  general.push({ label: '保存', onPick: () => void doSave() })
  if (general !== items) items.push({ label: '更多操作', children: general })
  ctxMenu.get().setItems(items)
  ctxMenu.get().show(x, y)
}
