import type { DocMeta } from '../app/types'
import type { BlockMeta } from '../virtual'

// 只有 Rust 已确认同源、同类的块才共享渲染结果。键随初始块表回收。
const templates = new WeakMap<BlockMeta, BlockMeta>()
export function repeatedTemplate(block: BlockMeta): BlockMeta | undefined {
  return templates.get(block)
}

// Rust OpenBlock::Run，仅用于大文稿首开。编辑后的块表始终是独立对象。
type Run = [number, number, number, number, number, number, number, number]
type Repeat = [number, number, number]
export type OpenMeta = Omit<DocMeta, 'blocks'> & { blocks: Array<BlockMeta | Run | Repeat> }

export function decodeOpenMeta(meta: OpenMeta): DocMeta {
  if (!meta.blocks.some(Array.isArray)) return meta as DocMeta
  const blocks: BlockMeta[] = []
  for (const row of meta.blocks) {
    if (!Array.isArray(row)) {
      blocks.push(row)
      continue
    }
    if (row.length === 3) {
      const [slot, u16_start, start_line] = row
      const template = meta.blocks[slot]
      if (!Number.isInteger(slot) || !template || Array.isArray(template) || blocks[slot] !== template) {
        throw new Error('文稿布局引用无效')
      }
      // 编辑会替换整个块。表格、列表等内部数组也不能被另一块的拖动操作修改。
      const copy = template.table_cols || template.list_items || template.quote_blocks || template.para_chars
        ? structuredClone(template) : template
      const block = { ...copy, u16_start, start_line }
      templates.set(template, template)
      templates.set(block, template)
      blocks.push(block)
      continue
    }
    const [count, lines, chars, est_chars, u, line, du, dl] = row
    if (row.length !== 8 || !Number.isInteger(count) || count <= 0 || count > meta.block_count - blocks.length) {
      throw new Error('段落索引区间无效')
    }
    for (let i = 0; i < count; i++) {
      blocks.push({ kind: 0, lines, chars, est_chars, u16_start: u + i * du, start_line: line + i * dl })
    }
  }
  if (blocks.length !== meta.block_count) throw new Error('文稿段落索引不完整')
  return { ...meta, blocks }
}
