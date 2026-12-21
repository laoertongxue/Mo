import { invoke } from '@tauri-apps/api/core'
import { docState, tid, tabs } from '../documents/session'
import { editorState } from './session'
import { type BlockMeta, readU16 } from '../virtual'

/** 取块源码（当前块直接用缓存；显式 tab 用于切换/排队时避免取到新标签的源码）。 */
export async function sourceOf(index: number, tab: string = tid()): Promise<string | null> {
  // 整篇选中时 activeRaw 是全文，不能当成这一块的源码。
  if (tab === docState.curId && !editorState.wholeDoc && index === editorState.activeBlock) return editorState.activeRaw
  return await invoke<string | null>('get_block_source', { tab, index })
}

/** 块元数据。当前标签的平移在虚拟滚动器上，后台标签的平移在 `t.u16` 上。 */
export function blockMeta(tab: string, i: number): BlockMeta | undefined {
  if (tab === docState.curId) return editorState.v.metaAt(i)
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  return readU16(t.blocks, t.u16, i)
}

/** 这个文档的行尾风格（Model B：写回磁盘要保持原样）。 */
export function eolOf(raw: string): string {
  return raw.includes('\r\n') ? '\r\n' : '\n'
}
