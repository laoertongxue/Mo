import { sourceOf } from './block-source'
import { searchState } from './search'
import { overlay, content, scroller } from '../app/dom'
import { editorState } from './session'
import type { SearchHit } from '../app/types'
import { SPAN_BAND_MAX } from './selection'
import { sourceRangeRects } from '../caret'

export function paintFindMarks(): void {
  const gen = ++searchState.findGen
  overlay.querySelectorAll('.md-find').forEach((n) => n.remove())
  const panel = document.getElementById('search-panel')
  if (!searchState.searchHits.length || !editorState.v) {
    if (panel) panel.style.top = ''
    return
  }
  void (async () => {
    const byBlock = new Map<number, SearchHit[]>()
    for (const h of searchState.searchHits) {
      const list = byBlock.get(h.block) || []
      list.push(h)
      byBlock.set(h.block, list)
    }
    const blocks = [...byBlock.keys()].sort((a, b) => a - b)
    const host = content.getBoundingClientRect()
    if (blocks.length > SPAN_BAND_MAX) {
      const a = editorState.v.blockFrame(blocks[0]!)
      const b = editorState.v.blockFrame(blocks[blocks.length - 1]!)
      if (a && b && gen === searchState.findGen) paintFindBand(a.top, Math.max(1, b.top + b.height - a.top))
      if (gen === searchState.findGen) nudgeFindClear()
      return
    }
    for (const block of blocks) {
      if (gen !== searchState.findGen) return
      const el = editorState.v.nodeAt(block)
      const frame = editorState.v.blockFrame(block)
      const meta = editorState.v.metaAt(block)
      if (!el || !meta) {
        if (frame) paintFindBand(frame.top, frame.height)
        continue
      }
      const src =
        block === editorState.activeBlock && editorState.activeRaw ? editorState.activeRaw : await sourceOf(block)
      if (gen !== searchState.findGen || src == null) continue
      for (const h of byBlock.get(block) || []) {
        const rects = sourceRangeRects(el, src, h.u16_start - meta.u16_start, h.u16_end - meta.u16_start)
        for (const rect of rects) {
          if (rect.width < 1) continue
          const mark = document.createElement('div')
          mark.className = 'md-find'
          mark.style.left = `${rect.left - host.left + content.scrollLeft}px`
          mark.style.top = `${rect.top - host.top + content.scrollTop}px`
          mark.style.width = `${rect.width}px`
          mark.style.height = `${Math.max(2, rect.height)}px`
          overlay.appendChild(mark)
        }
      }
    }
    if (gen === searchState.findGen) nudgeFindClear()
  })()
}

function paintFindBand(top: number, height: number): void {
  if (height < 1) return
  const mark = document.createElement('div')
  mark.className = 'md-find'
  mark.style.left = '0px'
  mark.style.top = `${top}px`
  mark.style.width = `${Math.max(content.clientWidth, 1)}px`
  mark.style.height = `${height}px`
  overlay.appendChild(mark)
}

/** 查找面板盖住命中时，先把正文往下让；已经到顶就改把面板挪到命中下面。 */
export function nudgeFindClear(): void {
  const panel = document.getElementById('search-panel')
  if (!panel || panel.hidden) {
    if (panel) panel.style.top = ''
    return
  }
  const marks = [...overlay.querySelectorAll<HTMLElement>('.md-find')]
  if (!marks.length) return
  const pr = panel.getBoundingClientRect()
  const covered = marks.find((m) => {
    const r = m.getBoundingClientRect()
    return r.width >= 1 && r.bottom > pr.top && r.top < pr.bottom && r.right > pr.left && r.left < pr.right
  })
  if (!covered) {
    panel.style.top = ''
    return
  }
  const r = covered.getBoundingClientRect()
  const delta = pr.bottom - r.top + 12
  if (scroller.scrollTop - delta >= 0) {
    scroller.scrollTop -= delta
    panel.style.top = ''
    return
  }
  panel.style.top = `${Math.round(r.bottom + 8)}px`
}
