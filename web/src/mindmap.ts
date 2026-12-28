import { openModal } from './ui/modal'

export type MindNode = { level: number; text: string; block: number }

export type MindmapView = {
  el: HTMLElement
  open: (nodes: MindNode[], onJump: (block: number) => void) => void
  close: () => void
  get visible(): boolean
}

export function createMindmapView(): MindmapView {
  const el = document.createElement('div')
  el.id = 'mindmap-view'
  el.setAttribute('aria-label', '思维导图')
  el.hidden = true
  el.innerHTML = `
    <header class="mode-view-bar" data-tauri-drag-region>
      <strong>思维导图</strong>
      <span class="mode-view-hint">方向键选择章节，回车跳转</span>
      <button type="button" class="mode-view-close" data-close>关闭</button>
    </header>
    <div class="mindmap-canvas" tabindex="-1"></div>
  `
  document.body.appendChild(el)
  const canvas = el.querySelector<HTMLElement>('.mindmap-canvas')!
  let dispose: (() => void) | null = null
  function close() {
    el.hidden = true
    dispose?.()
    dispose = null
    canvas.replaceChildren()
  }
  const exit = el.querySelector<HTMLButtonElement>('[data-close]')!
  exit.onclick = close

  return {
    el,
    open(nodes, jump) {
      el.hidden = false
      paint(canvas, nodes, jump)
      canvas.scrollTop = canvas.scrollLeft = 0
      dispose ??= openModal(el, close, canvas.querySelector<HTMLElement>('[tabindex="0"]') ?? exit)
    },
    close,
    get visible() {
      return !el.hidden
    },
  }
}

type Place = { x: number; y: number; w: number; n: MindNode; parent: number }

function paint(
  host: HTMLElement,
  nodes: MindNode[],
  onJump: (block: number) => void,
): void {
  host.innerHTML = ''
  if (nodes.length === 0) {
    host.innerHTML = '<p class="mode-view-empty">本文档没有标题。加上 # 标题后再打开导图。</p>'
    return
  }
  // 整片森林共用一个叶节点行号。各分支按文稿顺序排列，跨级标题只前进一列。
  const rowH = 52
  const colW = 234
  const boxW = 192
  const placed: Place[] = []
  const stack: number[] = []
  const children: number[][] = nodes.map(() => [])
  let maxX = 0
  let leaves = 0
  nodes.forEach((n, i) => {
    while (stack.length && nodes[stack[stack.length - 1]].level >= n.level) stack.pop()
    const parent = stack.at(-1) ?? -1
    if (parent >= 0) children[parent].push(i)
    const x = 12 + stack.length * colW
    placed.push({ x, y: 0, w: boxW, n, parent })
    maxX = Math.max(maxX, x + boxW + 12)
    stack.push(i)
  })
  for (const [i, p] of placed.entries()) {
    if (!children[i].length) p.y = 12 + rowH * leaves++
  }
  for (let i = placed.length - 1; i >= 0; i--) {
    const kids = children[i]
    if (kids.length) placed[i].y = (placed[kids[0]].y + placed[kids[kids.length - 1]].y) / 2
  }
  const maxY = leaves * rowH + 4
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`)
  svg.setAttribute('width', String(maxX))
  svg.setAttribute('height', String(maxY))

  for (const p of placed) {
    if (p.parent < 0) continue
    const parent = placed[p.parent]!
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    const x0 = parent.x + parent.w
    const y0 = parent.y + 16
    const x1 = p.x
    const y1 = p.y + 16
    const mx = (x0 + x1) / 2
    line.setAttribute('d', `M ${x0} ${y0} C ${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`)
    line.setAttribute('class', 'mindmap-edge')
    svg.appendChild(line)
  }

  const targets: SVGGElement[] = []
  let selected = 0
  function select(index: number) {
    if (!targets[index]) return
    targets[selected].tabIndex = -1
    selected = index
    const target = targets[selected]
    target.tabIndex = 0
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  for (const [index, p] of placed.entries()) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    g.setAttribute('class', 'mindmap-node')
    targets.push(g)
    g.tabIndex = index === 0 ? 0 : -1
    g.setAttribute('role', 'button')
    g.setAttribute('aria-label', p.n.text || '无标题')
    if (p.parent === -1) g.classList.add('map-root')
    const tooltip = document.createElementNS(svg.namespaceURI, 'title')
    tooltip.textContent = p.n.text
    g.append(tooltip)
    g.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const pos = new Map([
        ['ArrowUp', index - 1], ['ArrowDown', index + 1], ['Home', 0], ['End', nodes.length - 1],
        ['ArrowLeft', p.parent], ['ArrowRight', children[index][0] ?? -1],
      ]).get(e.key)
      if (pos === undefined && e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      if (pos !== undefined) select(pos)
      else onJump(p.n.block)
    })
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    rect.setAttribute('x', String(p.x))
    rect.setAttribute('y', String(p.y))
    rect.setAttribute('rx', '10')
    rect.setAttribute('width', String(p.w))
    rect.setAttribute('height', '32')
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    label.setAttribute('x', String(p.x + 12))
    label.setAttribute('y', String(p.y + 21))
    const text = Array.from(p.n.text || '无标题')
    label.textContent = text.length > 11 ? text.slice(0, 11).join('') + '…' : text.join('')
    g.appendChild(rect)
    g.appendChild(label)
    g.addEventListener('click', () => onJump(p.n.block))
    svg.appendChild(g)
  }
  host.appendChild(svg)
}
