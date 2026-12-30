/** 只保留最近两份文稿的小段渲染结果。每个片段必须仍属于同一块表、同一修订。 */
export type RenderPair = [string, string | null]
type Source = { rev: number; path: string; blocks: object[]; closing?: boolean }
type Entry = { owner: WeakRef<Source>; rev: number; path: string; blocks: WeakRef<object[]>; rows: Map<number,{block:WeakRef<object>; pair:RenderPair}> }

export class ViewportCache {
  private entries: Entry[] = []
  private timer?: ReturnType<typeof setTimeout>

  clear() {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.entries.length = 0
  }

  private touch(entry: Entry) {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.entries = [entry, ...this.entries.filter(e => e !== entry)].slice(0,2)
    this.timer = setTimeout(() => this.clear(), 1500)
  }

  private find(tab: Source) {
    return this.entries.find(e => e.owner.deref() === tab && e.rev === tab.rev &&
      e.path === tab.path && e.blocks.deref() === tab.blocks)
  }

  get(tab: Source, from: number, count: number): RenderPair[] | undefined {
    if (tab.closing || !count || count > 48) return
    const hit = this.find(tab)
    if (!hit) return
    const rows: RenderPair[] = []
    for (let i = from; i < from + count; i++) {
      const row = hit.rows.get(i)
      if (!row || !tab.blocks[i] || row.block.deref() !== tab.blocks[i]) return
      rows.push(row.pair)
    }
    this.touch(hit)
    return rows
  }

  set(tab: Source, from: number, rows: RenderPair[]) {
    if (tab.closing || !rows.length || rows.length > 48 || typeof WeakRef === 'undefined') return
    const entry = this.find(tab) ?? {
      owner: new WeakRef(tab), rev: tab.rev, path: tab.path, blocks: new WeakRef(tab.blocks),
      rows: new Map<number, {block:WeakRef<object>; pair:RenderPair}>(),
    }
    for (let k = 0; k < rows.length; k++) {
      const i = from + k, [html, src] = rows[k]
      const block = tab.blocks[i]
      if (!block || src === null || src.length + html.length > 4096) continue
      if (entry.rows.size >= 64 && !entry.rows.has(i)) entry.rows.delete(entry.rows.keys().next().value!)
      entry.rows.set(i, {block: new WeakRef(block), pair:rows[k]})
    }
    if (entry.rows.size) this.touch(entry)
  }
}
