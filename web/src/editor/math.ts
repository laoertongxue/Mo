import { srcModeOn, editorState } from './session'
import { tid } from '../documents/session'
import { mutateBlock } from './tables'

let mathTimer = 0
export function scheduleMathBar() {
  clearTimeout(mathTimer)
  mathTimer = window.setTimeout(showMathBar, 80)
}

function showMathBar() {
  // 先收掉上一块的编辑框并把它被撑高的块重测，避免残留高度 / 压住下一块。
  const oldBlocks = new Set<number>()
  document.querySelectorAll<HTMLElement>('.math-edit').forEach((n) => {
    const host = n.closest<HTMLElement>('.blk')
    const i = Number(host?.dataset.index)
    if (Number.isFinite(i) && host) oldBlocks.add(i)
    n.remove()
  })
  for (const i of oldBlocks) editorState.v?.remeasure(i)
  if (srcModeOn || editorState.activeBlock < 0) return
  const src = editorState.activeRaw
  const trimmed = src.trim()
  const formula =
    trimmed.startsWith('$$') ||
    trimmed.startsWith('$') ||
    trimmed.startsWith('```math') ||
    trimmed.startsWith('```katex')
  if (!formula) return
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  if (!blk) return
  const area = document.createElement('textarea')
  area.className = 'math-edit'
  area.value = src
  area.spellcheck = false
  area.setAttribute('aria-label', '编辑公式')
  const index = editorState.activeBlock
  const tabAtShow = tid()
  const before = src
  area.addEventListener('blur', () => {
    const next = area.value
    // 切了标签就丢弃旧块编辑，不能把旧 index 写进当前文档。
    if (next !== before && tid() === tabAtShow) void mutateBlock(index, () => next)
  })
  blk.appendChild(area)
  editorState.v?.remeasure(editorState.activeBlock)
}
