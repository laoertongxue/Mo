import { selection, editorState } from './session'
import { sourceOf, blockMeta } from './block-source'
import { proxy } from './instance'
import { clearSpan, queueNav } from './selection'
import { activateBlock } from './activation'
import { normToRaw, rawToNorm } from '../proxy'
import { drawCaret } from './caret'
import { pointToSource, caretRect } from '../caret'
import { tableEmptyCellRect } from '../table-dom'
import { cur, docState } from '../documents/session'
import { continueAfterDiagram, placeInGap } from './document-end'
import { visualEndOffset, visualStartOffset } from '../caret-entry'
import { afterGrapheme, stepCaret } from '../editing'
import { spanOrdered } from '../editor-context'

async function placeCaret(block: number, src: string, raw: number, shift: boolean) {
  raw = afterGrapheme(src, Math.max(0, Math.min(raw, src.length)))
  const anchor = selection.spanSel
  if (shift && block === (anchor?.aBlock ?? editorState.activeBlock) && raw === (anchor?.aRaw ?? editorState.caretRaw))
    shift = false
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

// 挂载邻段、读取源码期间可能切换文稿、重新点击、开始组字或发起编辑。
function navigationGuard() {
  const tab = docState.curId
  const seq = selection.dragSeq
  const edit = editorState.lastEdit
  return () => tab === docState.curId && seq === selection.dragSeq && edit === editorState.lastEdit &&
    !editorState.wholeDoc && !proxy.ime.isComposing && editorState.viewMode !== 'source'
}

async function moveToBlock(index: number, dir: -1 | 1, x: number, shift: boolean) {
  if (index < 0 || index >= editorState.v.metaCount()) return
  const current = navigationGuard()
  await editorState.v.ensureBlockVisible(index)
  if (!current()) return
  const src = await sourceOf(index)
  if (!current()) return
  const blk = editorState.v.nodeAt(index)
  if (src == null || !blk) return
  if (!shift && !editorState.atDocumentEnd) {
    const next = dir > 0 ? index : index + 1
    const rows = editorState.v.metaAt(next)?.blank_offsets?.length
    if (rows && placeInGap(next, dir > 0 ? 0 : rows - 1)) return
  }
  if (!shift && dir > 0 && await continueAfterDiagram(index)) return
  const box = blk.getBoundingClientRect()
  const y = dir < 0 ? box.bottom - 10 : box.top + 10
  const hit = pointToSource(blk, src, x, y)
  await placeCaret(index, src, hit ?? (dir < 0 ? src.length : 0), shift)
}

async function crossVertical(dir: -1 | 1, shift: boolean) {
  if (!shift && dir > 0 && await continueAfterDiagram(editorState.activeBlock)) return
  const blk = editorState.v.nodeAt(editorState.activeBlock)
  const rect = blk
    ? (tableEmptyCellRect(blk, editorState.activeRaw, editorState.caretRaw) ??
      caretRect(blk, editorState.activeRaw, editorState.caretRaw))
    : null
  if (blk && rect) {
    const x = rect.left + 1
    const y = dir < 0 ? rect.top - 8 : rect.bottom + 8
    const box = blk.getBoundingClientRect()
    if (y > box.top + (blk.style.paddingTop ? parseFloat(getComputedStyle(blk).paddingTop) : 0) && y < box.bottom) {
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

async function crossHorizontal(dir: -1 | 1, shift: boolean, shrinking = false) {
  const index = editorState.activeBlock + dir
  if (index < 0 || index >= editorState.v.metaCount()) return
  const current = navigationGuard()
  await editorState.v.ensureBlockVisible(index)
  if (!current()) return
  const src = await sourceOf(index)
  if (src == null || !current()) return
  // 进入标记块（标题/列表/引用/代码/表格）时跳过不可见结构标记；停在 raw 0 会让打字插到 `## ` 前。
  const kind = blockMeta(docState.curId, index)?.kind ?? 0
  const edge = dir < 0 ? visualEndOffset(src, kind) : visualStartOffset(src, kind)
  // 停在块与块的交界上时，两边偏移中间往往只隔着换行，选区画不出来。
  // 延伸选择时迈进相邻块一个字符，高亮、复制和替换才有可见的范围。
  const raw = shift && !shrinking ? stepCaret(src, edge, dir) : edge
  await placeCaret(index, src, raw, shift)
}

async function collapseSpan(key: string) {
  const ord = spanOrdered(selection.spanSel)
  if (!ord) return
  const current = navigationGuard()
  const toEnd = key === 'ArrowRight' || key === 'ArrowDown'
  const block = toEnd ? ord.b1 : ord.b0
  const raw = toEnd ? ord.r1 : ord.r0
  await editorState.v.scrollToBlock(block)
  if (!current()) return
  const src = await sourceOf(block)
  if (src == null || !current()) return
  await activateBlock(block, src, raw)
}

export function handleArrow(e: KeyboardEvent): boolean {
  const key = e.key
  const shift = e.shiftKey
  const ta = proxy.ta
  const pos = ta.selectionStart ?? 0
  const end = ta.selectionEnd ?? pos
  const gap = editorState.atDocumentEnd && cur()?.paragraphEnd?.gap
  if (gap) {
    const dir = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
    queueNav(async () => {
      if (!placeInGap(gap.index, gap.row + dir))
        await moveToBlock(dir < 0 ? gap.index - 1 : gap.index, dir, 0, false)
    })
    return true
  }
  if (editorState.atDocumentEnd && shift && (key === 'ArrowLeft' || key === 'ArrowUp')) {
    // 待输入段没有可选文字，先回到末块，避免创建指向不存在块的选区。
    queueNav(() => crossHorizontal(-1, false))
    return true
  }
  if (!shift && pos !== end && !selection.spanSel) return false
  if (!selection.spanSel && pos === end && ta.value === editorState.activeNorm)
    editorState.caretRaw = normToRaw(editorState.activeRaw, pos)
  if (selection.spanSel && !shift) {
    queueNav(() => collapseSpan(key))
    return true
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const dir = key === 'ArrowLeft' ? -1 : 1
    const atStart = pos === 0 && end === 0
    const atEnd = pos === ta.value.length && end === ta.value.length
    if (!selection.spanSel && ((dir < 0 && !atStart) || (dir > 0 && !atEnd))) return false
    queueNav(async () => {
      const span = selection.spanSel
      const shrinking = !!span && (span.aBlock - span.fBlock) * dir > 0
      if (span) {
        const src = editorState.activeRaw
        const step = stepCaret(src, editorState.caretRaw, dir)
        // 向外跨段时一次选中相邻字素和分隔符，反向也用一步退回原来的可见边界。
        if (step !== editorState.caretRaw && !(shrinking && step === (dir < 0 ? 0 : src.length))) {
          await placeCaret(editorState.activeBlock, src, step, true)
          return
        }
      }
      await crossHorizontal(dir, shift, shrinking)
    })
    return true
  }
  queueNav(() => crossVertical(key === 'ArrowUp' ? -1 : 1, shift))
  return true
}
