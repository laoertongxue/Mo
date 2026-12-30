import type { Issue } from './preflight'
import { HeadingAnchors } from './heading-anchors.ts'

export function classifyLink(raw: string) {
  const value = raw.trim()
  if (!value || value === '#' || /^(?:https?:|\/\/)\s*$/i.test(value)) return 'invalid'
  if (/^(?:https?:|\/\/)/i.test(value)) {
    try {
      const url = new URL(value.startsWith('//') ? 'https:' + value : value)
      return url.hostname ? 'network' : 'invalid'
    } catch { return 'invalid' }
  }
  if (value.startsWith('#')) return 'anchor'
  if (/^(?:mailto:|tel:)/i.test(value)) return 'contact'
  if (/^[a-z][a-z0-9+.-]*:|^[/\\?]|\\/i.test(value) || value.split('/').includes('..') ||
      new TextEncoder().encode(value).length > 4096) return 'unknown'
  return 'relative'
}

export function placeholder(text: string) {
  return text.match(/\{\{\s*[\p{L}_][\p{L}\p{N}_ .-]{0,60}\s*\}\}|【待(?:填(?:写)?|补(?:充)?|替换|确认)(?:[：:][^】\n]{1,40})?】/u)?.[0]
}

export function printableWidth(paper: string, margin: string) {
  return Math.floor(((paper === 'Letter' ? 215.9 : 210) - 2 * parseFloat(margin)) * 96 / 25.4)
}

function declaredWidth(table: HTMLTableElement) {
  let next = table.nextSibling
  while (next?.nodeType === Node.TEXT_NODE && !next.textContent?.trim()) next = next.nextSibling
  const widths = next?.nodeType === Node.COMMENT_NODE &&
    next.textContent?.match(/^\s*mo-cols:\s*(\d+(?:\s*,\s*\d+)*)\s*$/)?.[1]
  return widths ? widths.split(',').reduce((sum, n) => sum + Number(n), 0) : 0
}

type PendingLink = { block: number; target: string }
type Lookup = (paths: string[]) => Promise<(boolean | null)[]>

/** 交付前仅给核对建议。远程链接不请求，文件查询只传相对路径，不含参数。 */
export class ContentReview {
  private heading = ''
  private headings = new Map<number, string>()
  private anchors = new HeadingAnchors()
  private links: PendingLink[] = []
  private fragments: PendingLink[] = []
  private notes: Issue[] = []
  network = 0

  get firstNote() { return this.notes[0] }

  inspect(part: HTMLElement, block: number, pageWidth: number) {
    const headings = this.anchors.collect(part)
    if (headings.length) this.heading = (headings[headings.length - 1].textContent ?? '').trim().slice(0, 48)
    if (this.heading) this.headings.set(block, this.heading)
    for (const a of part.querySelectorAll('a[href]')) {
      if (a.closest('code,pre,.footnote-ref,.footnote-backref')) continue
      const target = a.getAttribute('href')!.trim()
      switch (classifyLink(target)) {
        case 'network': this.network++; break
        case 'invalid': this.note(block, '链接地址为空或格式错误'); break
        case 'unknown': this.note(block, '特殊地址或目录外链接未检查'); break
        case 'relative': this.links.push({block, target:target.split(/[?#]/)[0]}); break
        case 'anchor': this.fragments.push({block, target:target.slice(1)}); break
      }
    }
    if (/\{\{|【待/.test(part.textContent ?? '')) {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        if (node.parentElement?.closest('code,pre,script,style,kbd,samp,svg,[data-math-style]')) continue
        const match = placeholder(node.textContent ?? '')
        if (match) this.note(block, '请确认是否已替换 ' + match)
      }
    }
    for (const table of part.querySelectorAll('table')) {
      const width = Math.max(declaredWidth(table), table.scrollWidth)
      if (width > pageWidth + 1) this.note(block, '表格约 ' + width + ' px，可能超过可打印宽度 ' + pageWidth + ' px')
    }
  }

  private note(block: number, message: string) {
    this.notes.push({ block, message, note: true })
  }

  async finish(issues: Issue[], lookup: Lookup) {
    const anchors = this.anchors.resolve()
    for (const {block, target} of this.fragments) {
      let id = target
      try { id = decodeURIComponent(target) } catch { /* 无效转义按原字面核对 */ }
      if (!anchors.has(target) && !anchors.has(id)) this.note(block, '未找到对应的文内锚点')
    }
    const paths = Array.from(new Set(this.links.map(link => link.target)))
    const found = new Map<string, boolean | null>()
    for (let i = 0; i < paths.length; i += 128) {
      const batch = paths.slice(i, i + 128)
      const results = await lookup(batch)
      batch.forEach((path, j) => found.set(path, results[j]))
    }
    for (const {block, target} of this.links) {
      const result = found.get(target)
      if (result !== true) this.note(block, result === false ? '找不到链接指向的本地文件' : '本地链接未检查')
    }
    issues.push(...this.notes)
    issues.sort((a, b) => a.block - b.block)
    for (const item of issues) item.heading = this.headings.get(item.block)
  }
}
