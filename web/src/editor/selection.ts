import { selection, editorState } from './session'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { clearSpanMarks, spanOrdered } from '../editor-context'
import { overlay, content, scroller, srcMode } from '../app/dom'
import { toolsBar, refreshSelectionTools } from './selection-tools'
import { paintStats, statusState } from '../app/status'
import { cur } from '../documents/session'
import { applyFocusMark } from './modes'
import { drawCaret } from './caret'
import { sourceRangeRects } from '../caret'
import { selectClickedText } from './formatting'
import { activateAt } from './activation'
import { normToRaw } from '../proxy'
import { afterGrapheme, caretBoundary } from '../caret-boundary'
import { KIND } from '../virtual'

export let dragPlain = ''
let spanPaint = 0
export let navTail: Promise<void> = Promise.resolve()

function clearSpanPaint() {
  clearSpanMarks(overlay)
  // 全选带也是 .md-sel；普通选区清理不能把它顺手删掉（仍处于 wholeDoc 时补回来）。
  if (editorState.wholeDoc) syncWholeSelection()
}

export function clearSpan() {
  toolsBar.hidden = true
  selection.spanSel = null
  dragPlain = ''
  if (statusState.selectionChars) {
    statusState.selectionChars = 0
    paintStats()
  }
  document.getElementById('selection-live')?.replaceChildren()
  spanPaint++
  clearSpanPaint()
}

export function queueNav(job: () => Promise<void>) {
  const origin = cur()
  const seq = selection.dragSeq
  const edit = editorState.lastEdit
  const run = async () => {
    if (origin === cur() && seq === selection.dragSeq && edit === editorState.lastEdit && !proxy.ime.isComposing)
      await job()
  }
  navTail = navTail.then(run, run)
}

export const SPAN_BAND_MAX = 200

function paintBand(top: number, height: number): void {
  if (height < 1) return
  const mark = document.createElement('div')
  mark.className = 'md-sel'
  mark.style.left = '0px'
  mark.style.top = `${top}px`
  mark.style.width = `${Math.max(content.clientWidth, 1)}px`
  mark.style.height = `${height}px`
  wireSelDrag(mark)
  overlay.appendChild(mark)
}

/** 全选选区带：整篇只画一层，随滚动贴住视口（不依赖已挂载块数）。 */
function wholeSelectionBand(): HTMLElement | null {
  return overlay.querySelector<HTMLElement>(':scope > .whole-sel')
}

export function updateWholeBand(): void {
  const band = wholeSelectionBand()
  if (!band) return
  const n = editorState.v?.metaCount() ?? 0
  let total = 0
  if (n > 0) {
    const last = editorState.v.blockFrame(n - 1)
    if (last) total = last.top + last.height
  }
  const st = scroller.scrollTop
  const top = Math.min(st, total)
  const h = Math.max(0, Math.min(st + scroller.clientHeight, total) - top)
  band.style.left = '0px'
  band.style.top = `${top}px`
  band.style.width = `${Math.max(content.clientWidth, 1)}px`
  band.style.height = `${h}px`
  band.hidden = h < 1
}

/** 按 wholeDoc 状态同步全选视觉（#content.whole-selected / 选区带 / 专注模式不压暗）。 */
export function syncWholeSelection(): void {
  const on = editorState.wholeDoc && (editorState.v?.metaCount() ?? 0) > 0
  if (content.classList.contains('whole-selected') !== on) {
    content.classList.toggle('whole-selected', on)
    scroller.classList.toggle('whole-selected', on)
  }
  const band = wholeSelectionBand()
  if (!on) {
    band?.remove()
    return
  }
  if (!band) {
    const el = document.createElement('div')
    el.className = 'md-sel whole-sel'
    el.setAttribute('aria-hidden', 'true')
    overlay.appendChild(el)
  }
  updateWholeBand()
}

// 焦点离开编辑器（Tab/点工具栏/输入框）时清掉整篇选区态：不能留下 wholeDoc + 选区带
// 但输入无效（LIVE/F8）。不抢回焦点，只还原状态。
document.addEventListener('focusin', (e) => {
  if (!editorState.wholeDoc) return
  if (!editorState.v?.metaCount()) return
  const t = e.target as Node | null
  if (t && (t === proxy.ta || t === srcMode || content.contains(t))) return
  editorState.wholeDoc = false
  const tab = cur()
  if (tab) tab.whole = false
  clearSpan()
  applyFocusMark()
  drawCaret()
})

scroller.addEventListener(
  'scroll',
  () => {
    if (editorState.wholeDoc) updateWholeBand()
  },
  { passive: true },
)
window.addEventListener('resize', () => {
  if (editorState.wholeDoc) updateWholeBand()
})

function paintGlyphs(el: HTMLElement, src: string, s: number, e: number, host: DOMRect): number {
  let n = 0
  for (const r of sourceRangeRects(el, src, s, e)) {
    if (r.width < 1 || r.height < 1) continue
    const mark = document.createElement('div')
    mark.className = 'md-sel'
    mark.style.left = `${r.left - host.left}px`
    mark.style.top = `${r.top - host.top}px`
    mark.style.width = `${r.width}px`
    mark.style.height = `${r.height}px`
    wireSelDrag(mark)
    overlay.appendChild(mark)
    n++
  }
  return n
}

function wireSelDrag(mark: HTMLElement): void {
  mark.draggable = true
  mark.addEventListener('dragstart', (e) => {
    const text = dragPlain
    if (!text) {
      e.preventDefault()
      return
    }
    e.dataTransfer?.setData('text/plain', text)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
  })
  mark.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    const x = e.clientX
    const y = e.clientY
    const up = (ev: MouseEvent) => {
      window.removeEventListener('mouseup', up)
      if (Math.hypot(ev.clientX - x, ev.clientY - y) > 1) return
      if (e.detail >= 3) return selectClickedText(e.detail)
      mark.style.pointerEvents = 'none'
      const under = document.elementFromPoint(x, y) as HTMLElement | null
      mark.style.pointerEvents = ''
      const blk = under?.closest?.('.blk') as HTMLElement | null
      const index = Number(blk?.dataset.index)
      if (!Number.isFinite(index)) return
      void activateAt(index, x, y)
    }
    window.addEventListener('mouseup', up)
  })
}

export async function drawSpan() {
  if (proxy.ime.isComposing) return
  const gen = ++spanPaint
  const ord = spanOrdered(selection.spanSel)
  if (ord && !(ord.b0 === ord.b1 && ord.r0 === ord.r1)) {
    await paintSpanOrd(ord, gen)
    if (gen === spanPaint) refreshSelectionTools(!selection.dragging && !!toolsBar.hidden)
    return
  }
  if (gen !== spanPaint) return
  const previous = statusState.selectionChars
  if (previous) document.getElementById('selection-live')?.replaceChildren()
  clearSpanPaint()
  dragPlain = ''
  statusState.selectionChars = 0
  paintProxyRange()
  if (previous && !statusState.selectionChars) paintStats()
  if (statusState.selectionChars || !toolsBar.hidden) refreshSelectionTools()
}

async function paintSpanOrd(ord: { b0: number; r0: number; b1: number; r1: number }, gen: number): Promise<void> {
  const count = ord.b1 - ord.b0 + 1
  // 跨段撤销或重排时先备齐原文，再一次替换高亮和计数。旧请求晚到不能清空新选区。
  // 限定并发，避免在长文稿中逐段等待，或同时发出上万个请求。
  const sources: string[] = []
  for (let start = ord.b0; start <= ord.b1; start += 12) {
    const batch = await Promise.all(Array.from({ length: Math.min(12, ord.b1 - start + 1) },
      (_, k) => sourceOf(start + k)))
    if (gen !== spanPaint || proxy.ime.isComposing) return
    for (const src of batch) {
      if (src == null) return
      sources.push(src)
    }
  }
  clearSpanPaint()
  if (count > SPAN_BAND_MAX) {
    const a = editorState.v.blockFrame(ord.b0)
    const b = editorState.v.blockFrame(ord.b1)
    if (a && b) paintBand(a.top, Math.max(1, b.top + b.height - a.top))
  }
  const host = overlay.getBoundingClientRect()
  const parts: string[] = []
  for (let i = ord.b0; i <= ord.b1; i++) {
    const el = count > SPAN_BAND_MAX ? null : editorState.v.nodeAt(i)
    const frame = editorState.v.blockFrame(i)
    const src = sources[i - ord.b0]
    const paragraph = (i === ord.b0 || i === ord.b1) && editorState.v.metaAt(i)?.kind === KIND.PARAGRAPH
    const s = i !== ord.b0 ? 0 : paragraph ? caretBoundary(src, ord.r0) : ord.r0
    const e = i !== ord.b1 ? src.length : paragraph ? afterGrapheme(src, ord.r1) : ord.r1
    if (e <= s) continue
    parts.push(src.slice(s, e))
    if (!el) {
      if (count <= SPAN_BAND_MAX && frame) paintBand(frame.top, frame.height)
      continue
    }
    if (paintGlyphs(el, src, s, e, host) === 0 && frame) paintBand(frame.top, frame.height)
  }
  if (gen === spanPaint) {
    dragPlain = parts.join('\n')
    statusState.selectionChars = [...dragPlain].length
    announceSelection()
  }
}

/** 块内键盘选区：只量活动块，不把别的块拉进来。 */
function paintProxyRange(): void {
  if (editorState.wholeDoc || editorState.activeBlock < 0) return
  const a = proxy.ta.selectionStart ?? 0
  const b = proxy.ta.selectionEnd ?? a
  if (a === b || editorState.activeRaw === '\u200b') return
  const el = editorState.v.nodeAt(editorState.activeBlock)
  if (!el) return
  const s = normToRaw(editorState.activeRaw, Math.min(a, b))
  const e = normToRaw(editorState.activeRaw, Math.max(a, b))
  if (e <= s) return
  dragPlain = editorState.activeRaw.slice(s, e)
  statusState.selectionChars = [...dragPlain].length
  announceSelection()
  paintGlyphs(el, editorState.activeRaw, s, e, overlay.getBoundingClientRect())
}

function announceSelection(): void {
  // 跨段选区的原文在光标绘制之后才返回，状态栏要与高亮同一批更新。
  paintStats()
  let live = document.getElementById('selection-live')
  if (!live) {
    live = document.createElement('div')
    live.id = 'selection-live'
    live.className = 'sr-only'
    live.setAttribute('aria-live', 'polite')
    document.body.appendChild(live)
  }
  live.textContent = statusState.selectionChars > 0 ? `已选 ${statusState.selectionChars} 字` : ''
}

export function syncImeStrip(): void {
  const strip = document.getElementById('ime-strip')
  if (!strip) return
  if (!strip.hidden) strip.hidden = true
  if (strip.textContent) strip.textContent = ''
}
