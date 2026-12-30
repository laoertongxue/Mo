import { selection, editorState, editTail, enqueueTabEdit, mergeOpenTabs, takeMergeSeed } from './session'
import { blockMeta, eolOf, sourceOf } from './block-source'
import { proxy } from './instance'
import { readOnly } from './modes'
import { spanOrdered } from '../editor-context'
import { clearSpan } from './selection'
import { overlayState, scheduleDrawCaret } from './overlay'
import { editingSource } from './focus'
import { tid } from '../documents/session'
import { diff, normalizeSource, rawToNorm } from '../proxy'
import { afterGrapheme, caretBoundary } from '../caret-boundary'
import { isBurstEdit } from '../edit-burst'
import { standaloneImage } from './image-layout'
import { markdownGrid } from '../markup-edit'
import { locateCell } from '../table-grid'
import { KIND } from '../virtual'
import type { ProxyInputReason } from '../ime'
import { queueTyping } from './typing'
import { invoke } from './document-channel.ts'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'

// 合段、跨段替换的落点要等编辑结果返回才知道。仅在同一标签、同一条队列尾部
// 接续按键；普通段内键入仍走 queueTyping，不能拿旧焦点块的起点提交下一键。
type EditCaret = Pick<EditOut, 'caret_block' | 'caret_source' | 'caret_block_u16' | 'caret_u16' | 'restored_selection'> & { replacePlaceholder?: boolean }
type PendingCaret = { value: string; result?: EditCaret }
const pendingCarets = new WeakMap<Promise<void>, PendingCaret>()

export function pendingCaret(tab: string) {
  const tail = editTail.get(tab)
  return tail && pendingCarets.get(tail)
}

export function queueCaretEdit(tab: string, edit: (previous?: EditCaret, seed?: boolean) => Promise<EditOut | null | undefined>, merge = false) {
  const pending = pendingCaret(tab) ?? { value: proxy.ta.value }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const seed = merge && takeMergeSeed()
    const out = await edit(pending.result, seed)
    const last = editTail.get(tab) === tail
    if (!out) {
      // 撤销栈为空时，已排队的后续输入仍落在本来的插入点。
      if (!pending.result && tab === tid()) {
        const meta = blockMeta(tab, editorState.activeBlock)
        if (meta || (editorState.wholeDoc && editorState.v.metaCount() === 0)) pending.result = {
          caret_block: editorState.activeBlock, caret_source: editorState.activeRaw,
          caret_block_u16: meta?.u16_start ?? 0, caret_u16: editorState.caretRaw,
        }
      }
      // 连按撤销到空栈时，上一笔才是队列的最终选区。
      const range = pending.result?.restored_selection
      if (range && last && tab === tid() && !editingSource()) {
        if (proxy.ime.isComposing && overlayState.deferredPatch) {
          // 前一笔仍在等待组字结束，选区也随它一起恢复。
          overlayState.deferredPatch.restored_selection = range
        } else {
          const { aBlock, aRaw, fBlock, fRaw } = range
          selection.spanSel = { aBlock, aRaw, fBlock, fRaw }
          scheduleDrawCaret()
        }
      }
      return
    }
    pending.result = out
    // 在途粘贴或重做还会消费这个范围。中间选区不能再被下一键或粘贴事件命中。
    applyEdit(!last && out.restored_selection ? { ...out, restored_selection: undefined } : out, false, tab)
    if (merge) mergeOpenTabs.add(tab)
    // 块和光标已就位，分栏同步期间的新输入可直接使用常规键入队列。
    pendingCarets.delete(tail)
    if (tid() === tab) {
      if (proxy.ime.isComposing) {
        // 结束组字时代理会把上屏串移到这个新段。下一笔差分必须用同一份底稿，
        // 否则旧段和新段的首尾差异也会被当成刚刚输入的字。
        pending.value = editorState.activeNorm
        proxy.ime.deferCaret(pending.value, rawToNorm(editorState.activeRaw, editorState.caretRaw))
      } else pending.value = proxy.ta.value
    }
    await syncSourceView(tab)
  })
  const tail = editTail.get(tab)!
  pendingCarets.set(tail, pending)
}

export function insertAfterPending(value: string, sel: number, reason: ProxyInputReason): boolean {
  const tab = tid()
  const pending = pendingCaret(tab)
  if (!pending) return false
  const d = diff(pending.value, value, sel)
  if (!d) return true
  // 旧代理框可能还选着空段占位符。只取新输入的内容，不能把旧段的删除区间带过去。
  if (!d.text) return false
  pending.value = value
  const merge = reason === 'input' && isBurstEdit('', { start: 0, end: 0, text: d.text })
  queueCaretEdit(tab, async (previous, seed) => {
    if (!previous) return
    const range = previous.restored_selection
    if (range) {
      return invoke<EditOut>('edit', {
        tab, start: range.start, end: range.end, text: d.text,
        selectionBackward: range.aBlock > range.fBlock || (range.aBlock === range.fBlock && range.aRaw > range.fRaw),
        mergeSeed: merge,
      })
    }
    // 撤销图片排版的回包可能把焦点放在宽度后缀或注释中。
    const source = previous.caret_source
    if (/^\s*(?:!\[|<img\b)/i.test(source) && standaloneImage(source)) {
      const end = previous.caret_block_u16 + source.trimEnd().length
      return invoke<EditOut>('edit', { tab, start: end, end, text: '\n\n' + d.text, mergeSeed: merge })
    }
    if (previous.replacePlaceholder) {
      const start = previous.caret_block_u16
      return invoke<EditOut>('edit', { tab, start, end: start + 1, text: d.text, mergeSeed: merge })
    }
    const start = previous.caret_block_u16 + afterGrapheme(previous.caret_source, previous.caret_u16)
    return invoke<EditOut>('edit', { tab, start, end: start, text: d.text, merge, mergeSeed: seed })
  }, merge)
  return true
}

export async function replaceSpan(text: string, reason: 'input' | 'selection' = 'selection') {
  if (readOnly) return
  const span = selection.spanSel
  const ord = spanOrdered(span)
  if (!ord || (ord.b0 === ord.b1 && ord.r0 === ord.r1)) {
    clearSpan()
    return
  }
  const tab = tid()
  const m0 = editorState.v.metaAt(ord.b0)
  const m1 = editorState.v.metaAt(ord.b1)
  if (!m0 || !m1) return
  // 跨格应走矩形操作。缺失指针事件时也不能把分隔符、整行或对齐行当文字覆盖。
  if (ord.b0 === ord.b1 && m0.kind === KIND.TABLE && editorState.activeBlock === ord.b0) {
    const src = editorState.activeRaw
    const grid = markdownGrid(src)
    const first = grid && locateCell(src, grid, ord.r0)
    const last = grid && locateCell(src, grid, ord.r1)
    if (!first || !last || first.row !== last.row || first.col !== last.col) {
      clearSpan()
      proxy.setValue(editorState.activeNorm, rawToNorm(src, editorState.caretRaw))
      scheduleDrawCaret()
      return
    }
  }
  const inserted = normalizeSource(text).replace(/\n/g, eolOf(editorState.activeRaw))
  const mergeSeed = reason === 'input' && !!inserted && isBurstEdit('', { start: 0, end: 0, text: inserted })
  if (!mergeSeed && ord.b0 === ord.b1 && editorState.activeBlock === ord.b0 && !editTail.has(tab) && !editorState.wholeDoc) {
    // 同段选区替换与后续连打共用代理基准，避免第二键把旧选区带回来。
    const start = caretBoundary(editorState.activeRaw, ord.r0)
    const end = afterGrapheme(editorState.activeRaw, ord.r1)
    const value = normalizeSource(
      editorState.activeRaw.slice(0, start) + inserted + editorState.activeRaw.slice(end),
    )
    clearSpan()
    const caret = rawToNorm(editorState.activeRaw, start) + normalizeSource(inserted).length
    proxy.setValue(value, afterGrapheme(value, caret))
    queueTyping(value, performance.now(), 'selection', caret)
    return
  }
  clearSpan()
  // 同段与跨段直接键入都保留原始选区方向。粘贴、组字确认和换行仍单独成帧。
  queueCaretEdit(tab, async () => {
    // 只读取两个端点块。向外补齐被拖选截断的字素，中间未挂载的段落无需展开。
    const first = blockMeta(tab, ord.b0)
    const last = blockMeta(tab, ord.b1)
    if (!first || !last || first.kind !== m0.kind || last.kind !== m1.kind) return
    let { r0, r1 } = ord
    if (first.kind === KIND.PARAGRAPH && r0 > 0) {
      const src = await sourceOf(ord.b0, tab)
      if (src == null || r0 > src.length) return
      r0 = caretBoundary(src, r0)
    }
    if (last.kind === KIND.PARAGRAPH && r1 > 0) {
      const src = await sourceOf(ord.b1, tab)
      if (src == null || r1 > src.length) return
      r1 = afterGrapheme(src, r1)
    }
    const start = first.u16_start + r0
    const end = last.u16_start + r1
    if (end <= start) return
    return invoke<EditOut>('edit', {
      tab, start, end, text: inserted,
      ...(ord.b0 !== ord.b1 || mergeSeed ? {
        selectionBackward: span?.aBlock === ord.b1 && span.aRaw === ord.r1, mergeSeed,
      } : {}),
    })
  }, mergeSeed)
}
