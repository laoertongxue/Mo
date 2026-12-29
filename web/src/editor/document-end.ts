import { invoke } from '@tauri-apps/api/core'
import { caretEl, scroller } from '../app/dom'
import { renderStats } from '../app/status'
import type { ParagraphEnd } from '../app/types'
import { cur } from '../documents/session'
import { rawToNorm } from '../proxy'
import { blockMeta, gapPoint } from './block-source'
import { activateBlock } from './activation'
import { clearImageSelection } from './images'
import { proxy } from './instance'
import { readOnly } from './modes'
import { editTail, editorState, enqueueTabEdit, selection } from './session'
import { clearSpan } from './selection'
import { beginEmptyEdit, typingState, type InputRun } from './typing'

/** 点击只定位。分隔符和首笔文字共用一次编辑，避免产生空撤销、脏标记和草稿。 */
export async function continueAtEnd() {
  const tab = cur()
  if (!tab) return
  const seq = ++selection.dragSeq
  const current = () => cur() === tab && selection.dragSeq === seq && !readOnly &&
    !proxy.ime.isComposing && !editorState.srcComposing && editorState.viewMode !== 'source'
  if (!current()) return
  if (!editorState.v.metaCount() && !editTail.has(tab.id)) return beginEmptyEdit()
  // 点击当下就把输入与旧块隔开。排队取得精确文末偏移，随后到达的首笔与连打
  // 共用这个起点。不能先等待 paragraph_end，否则首字会落入原来的表格或粗体段。
  const run: InputRun = { tab: tab.id, start: -1, raw: '', whole: false, newParagraph: true }
  clearImageSelection()
  clearSpan()
  proxy.setValue('', 0)
  proxy.ta.focus({ preventScroll: true })
  const placement = enqueueTabEdit(tab.id, async () => {
    const cached = tab.paragraphEnd
    const point = (cached?.gap ? undefined : cached) ?? await invoke<ParagraphEnd | null>('paragraph_end', { tab: tab.id })
    const n = tab.blocks.length
    if (point) {
      run.start = point.offset
      run.endPoint = point
    } else {
      // 编辑器已建立待替换的空段。
      run.start = blockMeta(tab.id, n - 1)?.u16_start ?? -1
      run.raw = '\u200b'
    }
    if (run.tail !== tail || !current() || typingState.inputRun !== run) return
    if (!n) return beginEmptyEdit()
    if (point) {
      tab.paragraphEnd = point
      await activateBlock(n, '', 0)
    } else {
      await activateBlock(n - 1, '\u200b', 1)
      proxy.ta.setSelectionRange(0, 1)
    }
    const bottom = caretEl.getBoundingClientRect().bottom
    const limit = scroller.getBoundingClientRect().bottom - 16
    if (bottom > limit) scroller.scrollTop += bottom - limit
  })
  const tail = editTail.get(tab.id)!
  run.tail = tail
  typingState.inputRun = run
  try {
    await placement
  } catch (error) {
    if (current()) {
      proxy.setValue(editorState.activeNorm, rawToNorm(editorState.activeRaw, editorState.caretRaw))
      renderStats(String(error))
    }
  } finally {
    if (typingState.inputRun === run && run.tail === tail) typingState.inputRun = undefined
  }
}

/** 沿用文末待输入段。点击和上下键只改变落点，首笔输入才写入原文。 */
export function placeInGap(index: number, row: number): boolean {
  const tab = cur()
  const meta = editorState.v.metaAt(index)
  const gaps = meta?.blank_offsets
  if (!tab || !meta || !gaps || row < 0 || row >= gaps.length || readOnly ||
      editTail.has(tab.id) || proxy.ime.isComposing || editorState.srcComposing || editorState.viewMode === 'source') return false
  const point = gapPoint(meta, index, meta.start_line - 2 * (gaps.length - row))
  if (!point) return false
  selection.dragSeq++
  clearImageSelection()
  tab.paragraphEnd = point
  void activateBlock(editorState.v.metaCount(), '', 0)
  return true
}

/** 方向键只对文末图表特殊处理，普通段落保留原来的上下行导航。 */
export async function continueAfterDiagram(index: number): Promise<boolean> {
  const { v } = editorState
  if (readOnly || index < 0 || index !== v.metaCount() - 1 ||
      !v.nodeAt(index)?.querySelector(':scope > .md-mermaid, :scope > pre > code.language-mermaid')) return false
  await continueAtEnd()
  return true
}
