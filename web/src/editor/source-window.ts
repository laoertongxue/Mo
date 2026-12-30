// 原生 textarea 在 WebKit 中会给整篇文稿建行盒。只给它一个连续的、按行切分的编辑区。
// Rust 编辑、历史和选区始终使用全文坐标。只适用于不自动折行的源码栏。
export class SourceLines {
  readonly starts = [0]
  constructor(text: string) {
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) this.starts.push(i + 1)
  }
  line(at: number) {
    let lo = 0, hi = this.starts.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (this.starts[mid] <= at) lo = mid
      else hi = mid
    }
    return lo
  }
  // 输入只改变当前页内的行首。其余行只做数值平移，避免每个按键重扫全文。
  replacePage(page: { first: number; until: number; from: number; to: number }, value: string) {
    const next = new SourceLines(value).starts
    const extra = next.length - (page.until - page.first)
    const delta = value.length - (page.to - page.from)
    const end = page.first + next.length
    if (extra > 0) {
      for (let i = this.starts.length - 1; i >= page.until; --i) this.starts[i + extra] = this.starts[i] + delta
    } else if (extra || delta) {
      for (let i = page.until; i < this.starts.length; ++i) this.starts[i + extra] = this.starts[i] + delta
      this.starts.length += extra
    }
    for (let i = 0; i < next.length; i++) this.starts[page.first + i] = page.from + next[i]
    page.until = end
    page.to = page.from + value.length
  }
  around(row: number, text: string, last = row, visibleRows = 40) {
    // 源码不折行。只多排版上下各半屏，避免整页跳转时数百行反复进入原生文本容器。
    const bleed = Math.max(12, Math.ceil(visibleRows / 2))
    const first = Math.max(0, row - bleed)
    const until = Math.min(this.starts.length, Math.max(row + visibleRows, last + 1) + bleed)
    // 分页边界本身的换行留在原文中。文末空行则必须出现在编辑区里。
    const from = this.starts[first]
    const to = until === this.starts.length ? text.length : this.starts[until] - 1
    return { first, until, from, to }
  }
}

/** 不向原生文本控件交付共享整篇存储的子串。按 UTF-16 单元复制，保留组合输入中未配对的代理。 */
export function independentFragment(text: string, from: number, to: number): string {
  if (from === 0 && to === text.length) return text
  if (to <= from) return ''
  // 页一般小于 20k。避免对超长单行再创建一份同等大小的临时数值数组。
  const units = new Uint16Array(Math.min(4096, to - from))
  const pieces: string[] = []
  for (let start = from; start < to; start += units.length) {
    const count = Math.min(units.length, to - start)
    for (let i = 0; i < count; i++) units[i] = text.charCodeAt(start + i)
    pieces.push(String.fromCharCode(...units.subarray(0, count)))
  }
  return pieces.join('')
}
