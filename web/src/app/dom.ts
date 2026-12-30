import { editorState } from '../editor/session'
import { SourcePages } from '../editor/source-pages'
import { installSplit } from '../writing-ui'

export const scroller = document.querySelector<HTMLElement>('#scroller')!
export const spacer = document.querySelector<HTMLElement>('#spacer')!
export const content = document.querySelector<HTMLElement>('#content')!
export const stats = document.querySelector<HTMLElement>('#stats')!

// --- 编辑层（M2）-------------------------------------------------------
/** 光标 + 代理 textarea 的容器：挂在 content 里，随内容一起滚动。 */
export const overlay = document.createElement('div')
overlay.id = 'overlay'
export const caretEl = document.createElement('div')
caretEl.className = 'md-caret'
overlay.appendChild(caretEl)
/** 组字预编辑幽灵：代理 textarea 透明，必须单独画出来。 */
export const preeditEl = document.createElement('span')
// 连续确认和清空都修改这个节点，避免 WebKit 保留一队被替换的文字。
export const preeditText = document.createTextNode('')
preeditEl.appendChild(preeditText)
preeditEl.className = 'md-ime-preedit'
preeditEl.hidden = true
overlay.appendChild(preeditEl)
content.appendChild(overlay)

/** 源码编辑模式（逃生开关）：一块覆盖全屏的纯 textarea。 */
export const srcMode = document.createElement('textarea') as HTMLTextAreaElement & { pages?: SourcePages }
srcMode.id = 'srcmode'
srcMode.spellcheck = false
srcMode.setAttribute('aria-label', 'Markdown 源码')
{
  const mainpane = document.querySelector('#mainpane')
  const scrollerEl = document.querySelector('#scroller')
  if (mainpane && scrollerEl) mainpane.insertBefore(srcMode, scrollerEl)
  else document.body.appendChild(srcMode)
}
srcMode.addEventListener('focus', () => {
  editorState.splitLastSource = true
})
installSplit(srcMode, scroller)
srcMode.pages = new SourcePages(srcMode)

/** #content 里当前的 DOM 元素数（诊断用）。 */
export function elementsOf(): number {
  return content.getElementsByTagName('*').length
}

export const ui = {
  statusSaved: document.querySelector<HTMLElement>('#status-saved'),
  statusChars: document.querySelector<HTMLButtonElement>('#status-chars'),
  statusLine: document.querySelector<HTMLElement>('#status-line'),
  statusPerf: document.querySelector<HTMLElement>('#status-perf'),
  statusFocus: document.querySelector<HTMLButtonElement>('#status-focus'),
  statusTypewriter: document.querySelector<HTMLButtonElement>('#status-typewriter'),
  statusZen: document.querySelector<HTMLButtonElement>('#status-zen'),
  sourceBtn: document.querySelector<HTMLButtonElement>('#icon-source'),
  splitBtn: document.querySelector<HTMLButtonElement>('#icon-split'),
  welcome: document.querySelector<HTMLElement>('#welcome'),
}
