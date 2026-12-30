import type { ParagraphEnd } from '../app/types'
import { invoke } from './document-channel.ts'
import { docState, tid, tabs } from '../documents/session'
import { editorState } from './session'
import { type BlockMeta, readU16 } from '../virtual'

// 只保留已挂载元素的原文。块索引会平移，同一元素重用时必须核对元数据实例。
const mounted = new WeakMap<HTMLElement, { meta: BlockMeta; text: string }>()
export function rememberMounted(el: HTMLElement, meta: BlockMeta, text: string) {
  if (text.length <= 8192) mounted.set(el, { meta, text })
  else mounted.delete(el)
}
export function mountedSource(el: HTMLElement, meta: BlockMeta) {
  const hit = mounted.get(el)
  return hit && hit.meta === meta ? hit.text : undefined
}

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

/** 空段由相邻段之间的换行表示。保存会移除临时占位符，但保留源码行号。 */
export function gapPoint(meta: BlockMeta, index: number, line: number): ParagraphEnd | undefined {
  const gaps = meta.blank_offsets
  const reverse = (meta.start_line - line) / 2 - 1
  const distance = gaps?.[reverse]
  if (!gaps || !distance) return
  return {
    offset: meta.u16_start - distance, prefix: '', line,
    eol: distance - (gaps[reverse - 1] ?? 0) >= 4 ? '\r\n' : '\n',
    gap: { index, row: gaps.length - 1 - reverse },
  }
}
