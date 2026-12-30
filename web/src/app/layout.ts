import { drawCaret } from '../editor/actions'
import { updateWholeBand } from './actions'
import { caretEl, scroller, ui } from './dom'
import { configState } from '../settings/preferences'
import { editorState } from '../editor/session'

/** 顶部栏的高度写进 CSS 变量——滚动容器要给它让位。 */
export function syncTopbarHeight() {
  const bar = document.querySelector<HTMLElement>('#topbar')
  if (!bar) return
  const height = `${bar.offsetHeight}px`
  const style = document.documentElement.style
  if (style.getPropertyValue('--topbar-h') !== height) style.setProperty('--topbar-h',height)
}

export function syncSrcButtons(): void {
  const sourceOn = editorState.viewMode === 'source'
  const splitOn = editorState.viewMode === 'split'
  if (ui.sourceBtn) {
    ui.sourceBtn.classList.toggle('on', sourceOn)
    ui.sourceBtn.setAttribute('aria-pressed', sourceOn ? 'true' : 'false')
  }
  if (ui.splitBtn) {
    ui.splitBtn.classList.toggle('on', splitOn)
    ui.splitBtn.setAttribute('aria-pressed', splitOn ? 'true' : 'false')
  }
  document.documentElement.dataset.view = editorState.viewMode
}

export const layoutState = {
  /** 版心宽度 / 字号变了才需要整篇重新估高；模式切换只是视口尺寸变。 */
  lastColWidth: configState.prefs.colWidth,
}
let relayoutTimer = 0

export function relayoutSoon(wait = 30): void {
  clearTimeout(relayoutTimer)
  relayoutTimer = window.setTimeout(relayoutNow, wait)
}

export function relayoutNow(): void {
  clearTimeout(relayoutTimer)
  const v = editorState.v
  if (!v) return
  const whole = editorState.wholeDoc && v.metaCount() > 0
  const redraw = !whole && editorState.viewMode === 'wysiwyg' &&
    (editorState.activeBlock >= 0 || editorState.wholeDoc)
  // 虚拟滚动器保留首屏块。只有插入点原本可见时，才额外补偿段内重新折行的位移。
  const before = redraw ? caretEl.getBoundingClientRect() : null
  const viewport = scroller.getBoundingClientRect()
  v.relayout()
  if (whole) updateWholeBand()
  if (!before) return
  drawCaret()
  if (!before.height || before.bottom <= viewport.top || before.top >= viewport.bottom ||
    scroller.classList.contains('typewriter')) return
  const after = caretEl.getBoundingClientRect()
  if (after.height && Math.abs(after.top - before.top) >= 1) {
    scroller.scrollTop += after.top - before.top
    v.update()
  }
}
