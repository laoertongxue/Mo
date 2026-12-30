import { invoke } from './document-channel.ts'
import type { SourcePage } from './source-pages'

type MetaAt = (i: number) => { u16_start: number } | undefined
type Request = <T>(name: string, args: Record<string, unknown>) => Promise<T>

/** 命令只取得涉及的块。重排需要首尾相邻块的分隔行、缩进和行首上下文。 */
export async function readBlockWindow(
  tab: string, metaAt: MetaAt, from: number, to: number, neighbors = false, request: Request = invoke,
) {
  const lo = Math.min(from, to), hi = Math.max(from, to)
  if (lo < 0 || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || !metaAt(lo) || !metaAt(hi))
    throw new Error('文稿范围已变化')
  const first = neighbors ? Math.max(0,lo-1) : lo
  const last = neighbors && metaAt(hi+1) ? hi+1 : hi
  const origin = first === 0 ? 0 : metaAt(first)!.u16_start
  const limit = metaAt(last+1)?.u16_start
  const starts: number[] = []
  for (let i=first; i<=last; i++) starts.push(metaAt(i)!.u16_start - origin)
  const page = await request<SourcePage>('source_page', {tab, at:origin, rows:16})
  const stop = limit ?? page.extent
  if (origin < 0 || stop < origin || stop > page.extent ||
      starts.some((x,i) => x < 0 || x >= stop-origin || (i && x <= starts[i-1])))
    throw new Error('段落索引已变化')
  const pieces: string[] = []
  let at = origin
  if (page.origin <= at && page.origin + page.raw.length > at) {
    const head = page.raw.slice(at-page.origin,stop-page.origin)
    pieces.push(head)
    at += head.length
  }
  while (at < stop) {
    // Rust 可为代理对及 CRLF 将分片缩短，下一笔按返回的实际码元数续读。
    const end = Math.min(stop,at + 96*1024)
    const part = await request<string>('source_slice', {tab,version:page.version,start:at,end})
    if (!part || part.length > end-at) throw new Error('原文分片不完整')
    pieces.push(part)
    at += part.length
  }
  return {text:pieces.join(''), origin, first, starts, crlf:page.crlf}
}

export function absoluteChange<T extends {start:number;end:number}>(change: T, origin: number) {
  return {...change, start:change.start+origin, end:change.end+origin}
}
