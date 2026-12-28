import { drawCaret } from '../editor/actions'
import { updateWholeBand } from './actions'
import { ui } from './dom'
import { configState } from '../settings/preferences'
import { editorState } from '../editor/session'

/** 顶部栏的高度写进 CSS 变量——滚动容器要给它让位。 */
export function syncTopbarHeight() {
  const bar = document.querySelector<HTMLElement>('#topbar')
  if (!bar) return
  document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`)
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
  relayoutTimer = window.setTimeout(() => {
    // relayout 已读取挂载块高度、按真实段落校准并更新视口。
    editorState.v?.relayout()
    if (editorState.wholeDoc) updateWholeBand()
    // 只重画投影。字号或列宽变动不产生键盘事件，代理框仍可能停在旧行。
    else if (editorState.viewMode === 'wysiwyg' && editorState.activeBlock >= 0) drawCaret()
  }, wait)
}
