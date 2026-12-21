import { selection, editorState } from './session'
import { sourceOf, blockMeta } from './block-source'
import { proxy } from './instance'
import { clearSpan, queueNav } from './selection'
import { activateBlock } from './activation'
import { rawToNorm } from '../proxy'
import { drawCaret } from './caret'
import { pointToSource, caretRect } from '../caret'
import { tableEmptyCellRect } from '../table-dom'
import { docState } from '../documents/session'
import { visualEndOffset, visualStartOffset } from '../caret-entry'
import { stepCaret } from '../editing'
import { spanOrdered } from '../editor-context'

async function placeCaret(block: number, src: string, raw: number, shift: boolean) {
  raw = Math.max(0, Math.min(raw, src.length))
  if (shift) {
    if (!selection.spanSel)
      selection.spanSel = { aBlock: editorState.activeBlock, aRaw: editorState.caretRaw, fBlock: block, fRaw: raw }
    else {
      selection.spanSel.fBlock = block
      selection.spanSel.fRaw = raw
    }
    if (block !== editorState.activeBlock) await activateBlock(block, src, raw, true, true)
    else {
      editorState.caretRaw = raw
      const n = rawToNorm(src, raw)
      proxy.ta.setSelectionRange(n, n)
      drawCaret()
    }
    return
  }
  clearSpan()
  if (block === editorState.activeBlock) {
    editorState.caretRaw = raw
    const n = rawToNorm(src, raw)
    proxy.ta.setSelectionRange(n, n)
    drawCaret()
    return
  }
  await activateBlock(block, src, raw)
}

async function moveToBlock(index: number, dir: -1 | 1, x: number, shift: boolean) {
  if (index < 0 || index >= editorState.v.metaCount()) return
  await editorState.v.ensureBlockVisible(index)
  const src = await sourceOf(index)
  const blk = editorState.v.nodeAt(index)
  if (src == null || !blk) return
  const box = blk.getBoundingClientRect()
  const y = dir < 0 ? box.bottom - 10 : box.top + 10
  const hit = pointToSource(blk, src, x, y)
  await placeCaret(index, src, hit ?? (dir < 0 ? src.length : 0), shift)
}

async function crossVertical(dir: -1 | 1, shift: boolean) {
  const blk = editorState.v.nodeAt(editorState.activeBlock)
  const rect = blk
    ? (tableEmptyCellRect(blk, editorState.activeRaw, editorState.caretRaw) ??
      caretRect(blk, editorState.activeRaw, editorState.caretRaw))
    : null
  if (blk && rect) {
    const x = rect.left + 1
    const y = dir < 0 ? rect.top - 8 : rect.bottom + 8
    const box = blk.getBoundingClientRect()
    if (y > box.top && y < box.bottom) {
      const hit = pointToSource(blk, editorState.activeRaw, x, y)
      if (hit != null && hit !== editorState.caretRaw) {
        await placeCaret(editorState.activeBlock, editorState.activeRaw, hit, shift)
        return
      }
    }
    await moveToBlock(editorState.activeBlock + dir, dir, rect.left, shift)
    return
  }
  await moveToBlock(editorState.activeBlock + dir, dir, 0, shift)
}

async function crossHorizontal(dir: -1 | 1, shift: boolean) {
  const index = editorState.activeBlock + dir
  if (index < 0 || index >= editorState.v.metaCount()) return
  await editorState.v.ensureBlockVisible(index)
  const src = await sourceOf(index)
  if (src == null) return
  // 进入标记块（标题/列表/引用/代码/表格）时跳过不可见结构标记；停在 raw 0 会让打字插到 `## ` 前。
  const kind = blockMeta(docState.curId, index)?.kind ?? 0
  const edge = dir < 0 ? visualEndOffset(src, kind) : visualStartOffset(src, kind)
  // 停在块与块的交界上时，两边偏移中间往往只隔着换行，选区画不出来。
  // 延伸选择时迈进相邻块一个字符，高亮、复制和替换才有可见的范围。
  const raw = shift ? stepCaret(src, edge, dir) : edge
  await placeCaret(index, src, raw, shift)
}

async function collapseSpan(key: string) {
  const ord = spanOrdered(selection.spanSel)
  clearSpan()
  if (!ord) return
  const toEnd = key === 'ArrowRight' || key === 'ArrowDown'
  const block = toEnd ? ord.b1 : ord.b0
  const raw = toEnd ? ord.r1 : ord.r0
  await editorState.v.scrollToBlock(block)
  const src = await sourceOf(block)
  if (src == null) return
  await activateBlock(block, src, raw)
}

export function handleArrow(e: KeyboardEvent): boolean {
  const key = e.key
  const shift = e.shiftKey
  const ta = proxy.ta
  const pos = ta.selectionStart ?? 0
  const end = ta.selectionEnd ?? pos
  if (!shift && pos !== end && !selection.spanSel) return false
  if (selection.spanSel && !shift) {
    queueNav(() => collapseSpan(key))
    return true
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const dir = key === 'ArrowLeft' ? -1 : 1
    const atStart = pos === 0 && end === 0
    const atEnd = pos === ta.value.length && end === ta.value.length
    if (!selection.spanSel && ((dir < 0 && !atStart) || (dir > 0 && !atEnd))) return false
    if (selection.spanSel && ((dir < 0 && pos > 0) || (dir > 0 && pos < ta.value.length))) {
      queueNav(async () => {
        const src = editorState.activeRaw
        const step = stepCaret(src, editorState.caretRaw, dir)
        await placeCaret(editorState.activeBlock, src, step, true)
      })
      return true
    }
    queueNav(() => crossHorizontal(dir, shift))
    return true
  }
  queueNav(() => crossVertical(key === 'ArrowUp' ? -1 : 1, shift))
  return true
}
