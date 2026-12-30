const headings = 'h1,h2,h3,h4,h5,h6'

/** 预检会分块卸载 DOM，只留下标题文本和显式锚点，等全文扫描后再统一编号。 */
export class HeadingAnchors {
  private explicit = new Set<string>()
  private names: string[] = []

  add(text: string) {
    this.names.push(text.trim().toLowerCase().replace(/\s+/g, '-'))
  }

  collect(root: HTMLElement) {
    for (const el of root.querySelectorAll('[id],a[name]')) {
      if (el.id) this.explicit.add(el.id)
      const name = el.getAttribute('name')
      if (name) this.explicit.add(name)
    }
    const list = root.querySelectorAll<HTMLElement>(headings)
    for (const el of list) {
      if (!el.id) this.add(el.textContent ?? '')
    }
    return list
  }

  resolve(assign?: (id: string, index: number) => void) {
    const ids = new Set(this.explicit)
    const next = new Map<string, number>()
    this.names.forEach((base, index) => {
      if (!base) return
      let n = next.get(base) ?? 0
      let id = n ? base + '-' + n : base
      // 外层容器也有 id。不要让“回到标题”实际跳到文稿顶部。
      while (ids.has(id) || id === 'content' || id === 'print-root') id = base + '-' + ++n
      next.set(base, n + 1)
      ids.add(id)
      assign?.(id, index)
    })
    return ids
  }
}

/** 跳转以链接目的地为准，显示文案可能恰好是另一节的标题。 */
export function findHeading<T extends { text: string }>(items: T[], target: string) {
  if (!target) return
  const anchors = new HeadingAnchors()
  for (const item of items) anchors.add(item.text)
  let found: T | undefined
  anchors.resolve((id, i) => { if (id === target) found = items[i] })
  return found ?? items.find(item => item.text.trim() === target)
}

/** 仅对成品副本补锚点，不修改正在编辑的块或磁盘源码。 */
export function assignHeadingAnchors(root: HTMLElement) {
  const anchors = new HeadingAnchors()
  const pending = [...anchors.collect(root)].filter(el => !el.id)
  anchors.resolve((id, index) => { pending[index].id = id })
}
