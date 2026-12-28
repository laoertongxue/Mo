import { sourceOf } from './block-source'
import { searchState } from './search'
import { overlay, content, scroller } from '../app/dom'
import { editorState } from './session'
import type { SearchHit } from '../app/types'
import { sourceRangeRects } from '../caret'

// 虚拟列表会卸载离开视口的块。只标注真实字形，避免整段或整屏染色。
let repaintTimer = 0
function scheduleVisibleMarks() {
  if (!searchState.searchHits.length) return
  window.clearTimeout(repaintTimer)
  repaintTimer = window.setTimeout(() => paintFindMarks(false), 90)
}
scroller.addEventListener('scroll', scheduleVisibleMarks, { passive: true })
window.addEventListener('resize', scheduleVisibleMarks)

export function paintFindMarks(ensureVisible = true): void {
  window.clearTimeout(repaintTimer)
  const gen = ++searchState.findGen
  const clear = () => overlay.querySelectorAll('.md-find').forEach(n => n.remove())
  if (!searchState.searchHits.length || !editorState.v || editorState.viewMode === 'source') {
    clear()
    const panel = document.getElementById('search-panel')
    if (panel) panel.style.top = ''
    return
  }
  void (async () => {
    const active = searchState.searchHits[searchState.searchCur]
    const byBlock = new Map<number, SearchHit[]>()
    for (const hit of searchState.searchHits) {
      if (!editorState.v.nodeAt(hit.block)) continue
      const group = byBlock.get(hit.block)
      if (group) group.push(hit)
      else byBlock.set(hit.block, [hit])
    }
    const next = document.createDocumentFragment()
    for (const [block, hits] of byBlock) {
      if (gen !== searchState.findGen) return
      const src = block === editorState.activeBlock && editorState.activeRaw ? editorState.activeRaw : await sourceOf(block)
      if (gen !== searchState.findGen) return
      const el = editorState.v.nodeAt(block)
      const meta = editorState.v.metaAt(block)
      if (!el?.isConnected || !meta || src == null) continue
      // 读源码期间跳转可能已经滚动，矩形和绘制原点必须来自同一帧。
      const host = content.getBoundingClientRect()
      for (const hit of hits) {
        const rects = sourceRangeRects(el, src, hit.u16_start - meta.u16_start, hit.u16_end - meta.u16_start)
        for (const rect of rects) {
          if (rect.width < 1 || rect.height < 1) continue
          const mark = document.createElement('div')
          mark.className = hit === active ? 'md-find current' : 'md-find'
          mark.style.left = `${rect.left - host.left + content.scrollLeft}px`
          mark.style.top = `${rect.top - host.top + content.scrollTop}px`
          mark.style.width = `${rect.width}px`
          mark.style.height = `${rect.height}px`
          next.appendChild(mark)
        }
      }
    }
    if (gen !== searchState.findGen) return
    clear()
    overlay.appendChild(next)
    if (ensureVisible) nudgeFindClear()
  })()
}

/** 查找面板盖住命中时，先把正文往下让；已经到顶就改把面板挪到命中下面。 */
export function nudgeFindClear(): void {
  const panel = document.getElementById('search-panel')
  if (!panel || panel.hidden) {
    if (panel) panel.style.top = ''
    return
  }
  const marks = [...overlay.querySelectorAll<HTMLElement>('.md-find.current')]
  if (!marks.length) return
  panel.style.top = ''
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
  const below = Math.round(r.bottom + 8)
  const limit = window.innerHeight - pr.height - 12
  if (below > limit && r.top > pr.height + 54) panel.style.top = `${Math.round(r.top - pr.height - 8)}px`
  else panel.style.top = `${Math.min(limit, below)}px`
}
