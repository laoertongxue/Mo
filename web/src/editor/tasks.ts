import { proxy } from './instance'
import { normalizeSource } from '../proxy'
import { sourceOf, blockMeta } from './block-source'
import { invoke } from '@tauri-apps/api/core'
import { tid, docState } from '../documents/session'
import { editorState, enqueueTabEdit } from './session'
import { activateBlock } from './activation'
import { visualStartOffset } from '../caret-entry'
import { srcRange } from '../caret'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'

/**
 * 点脚注引用 → 跳到定义块（M3.1）。
 *
 * 定义块可能在文档另一头，所以是**跨块**跳转：
 * 先让 Rust 查标签 → 块索引，再让虚拟滚动器滚过去，最后把光标放进定义块。
 */

export async function jumpToFootnote(sup: HTMLElement) {
  const a = sup.querySelector('a[href^="#fn-"]')
  const href = a?.getAttribute('href') ?? ''
  let label = href.slice('#fn-'.length)
  try {
    // comrak 的 escape_href 会把非安全字符百分号编码
    label = decodeURIComponent(label)
  } catch {
    /* 转义坏了就按原样查 */
  }
  const idx = await invoke<number | null>('footnote_block', { tab: tid(), label })
  if (idx === null || idx === undefined) return
  await editorState.v.scrollToBlock(idx)
  const src = await sourceOf(idx)
  // 脚注定义是 OTHER 块：落在 `[^f]: ` 之后，否则第一键就破坏定义。
  if (src !== null) await activateBlock(idx, src, visualStartOffset(src, 11))
}

/**
 * 勾选 / 取消勾选任务列表项：把源码里的 "[ ]" ↔ "[x]" 换掉。
 *
 * 走的是**同一条 edit 路径**（全局 UTF-16 区间），所以撤销/重做、
 * 窗口重索引全都自动生效，不需要额外的历史机制。
 */
export async function setTaskChecked(input: HTMLInputElement, checked: boolean) {
  const li = input.closest('li') as HTMLElement | null
  const blk = li?.closest('.blk') as HTMLElement | null
  if (!li || !blk) return
  const index = Number(blk.dataset.index)
  const tab = tid()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const src =
      tab === docState.curId && !editorState.wholeDoc && index === editorState.activeBlock
        ? editorState.activeRaw
        : await invoke<string | null>('get_block_source', { tab, index })
    if (src === null) return
    const range = srcRange(li)
    if (!range) return
    const m = /\[([ xX])\]/.exec(src.slice(range.s, range.e))
    if (!m) return
    if ((m[1] !== ' ') === checked) return
    const meta = blockMeta(tab, index)
    if (!meta) return
    const local = range.s + m.index
    const marker = checked ? '[x]' : '[ ]'
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start + local,
      end: meta.u16_start + local + 3,
      text: marker,
    })
    // 活动列表的代理框同样保存源码。保留原选区，防止下一次打字将勾选状态冲回。
    if (tab === docState.curId && index === editorState.activeBlock && !editorState.wholeDoc) {
      const next = src.slice(0, local) + marker + src.slice(local + 3)
      const before = editorState.activeNorm
      editorState.activeRaw = next
      editorState.activeNorm = normalizeSource(next)
      const ta = proxy.ta
      if (ta.value === before) {
        const { selectionStart, selectionEnd, selectionDirection } = ta
        proxy.setValue(editorState.activeNorm, selectionStart)
        ta.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      }
    }
    applyEdit(out, true, tab)
    await syncSourceView(tab)
  })
}
