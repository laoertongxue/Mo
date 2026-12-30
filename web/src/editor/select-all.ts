import { invoke } from '@tauri-apps/api/core'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { clearSpan } from './selection'
import { tid, cur } from '../documents/session'
import { editTail, editorState } from './session'
import { readSourceText, releaseSourceCopy } from './source'
import { normalizeSource } from '../proxy'
import { applyFocusMark } from './modes'
import { drawCaret } from './caret'
import { renderStats } from '../app/status'
import { beginEmptyEdit } from './typing'
import { activateBlock } from './activation'
import { visualEndOffset, visualStartOffset } from '../caret-entry'

// --- Ctrl+A / Ctrl+C ----------------------------------------------------

/** Ctrl+A：选中**全部源码**（不是 DOM）——直接输入就替换整个文档。 */
export async function selectAll() {
  if (proxy.ime.isComposing) return
  clearSpan()
  const tab = tid()
  await editTail.get(tab)
  if (tab !== tid() || proxy.ime.isComposing) return
  const owner = cur()
  const rev = owner?.rev
  const lazy = owner && owner.byteLen >= 1024 * 1024 && editorState.viewMode === 'wysiwyg'
  const extent = lazy ? await invoke<number>('document_extent', { tab }) : undefined
  const text = extent === undefined ? await readSourceText(tab) : ''
  if (!owner || owner !== cur() || rev !== owner.rev || editTail.has(tab) || proxy.ime.isComposing) return
  editorState.wholeDoc = true
  editorState.activeBlock = -1
  editorState.activeRaw = text
  editorState.activeNorm = extent ? '\ufffc' : normalizeSource(text)
  editorState.caretRaw = extent ?? text.length
  const t = cur()
  if (t) {
    t.wholeExtent = extent
    t.fullRaw = text
    t.whole = true
    t.activeBlock = -1
    t.activeRaw = text
    t.activeNorm = editorState.activeNorm
    t.caretRaw = editorState.caretRaw
  }
  proxy.selectDocument(editorState.activeNorm)
  // 启动首屏/菜单触发时 activeElement 可能还是 BODY：不聚焦代理框的话全选带出现了，
  // 但普通字符/Backspace 落在 BODY 上全无效（LIVE2-01）。
  proxy.ta.focus({ preventScroll: true })
  applyFocusMark()
  // 旧光标停在全选前的位置会继续闪：wholeDoc 分支会把它隐藏。
  drawCaret()
  renderStats('已选中全文（直接输入将替换整个文档）')
}

/** Esc/方向键退出全选：恢复常规块编辑，同时清掉全选带/专注压暗（整篇内容/撤销栈不动）。 */
export async function exitWholeSelection(edge: 'viewport' | 'start' | 'end' = 'viewport'): Promise<void> {
  if (!editorState.wholeDoc) return
  editorState.wholeDoc = false
  const t = cur()
  if (t) {
    t.whole = false
    t.wholeExtent = undefined
    releaseSourceCopy(t)
  }
  clearSpan()
  applyFocusMark()
  drawCaret()
  const n = editorState.v?.metaCount() ?? 0
  if (n === 0) {
    beginEmptyEdit()
    return
  }
  const idx =
    edge === 'start' ? 0 : edge === 'end' ? n - 1 : Math.max(0, Math.min(n - 1, editorState.v.viewportBlock()))
  const src = await sourceOf(idx)
  if (src != null) {
    // 与大纲/跨块入口一致：不要停在 `## ` / `- ` / `> ` / 代码围栏前，否则退出全选后一打字/IME 就插到标记前。
    const kind = editorState.v.metaAt(idx)?.kind ?? 0
    const at = edge === 'end' ? visualEndOffset(src, kind) : visualStartOffset(src, kind)
    await activateBlock(idx, src, at)
  } else beginEmptyEdit()
}
