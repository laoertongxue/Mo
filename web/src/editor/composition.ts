import { drawCaret } from './actions'
import { proxy } from './instance'
import { overlayState, scheduleDrawCaret } from './overlay'
import { preeditEl, preeditText, caretEl } from '../app/dom'
import { normalizeSource, diff } from '../proxy'
import { editorState } from './session'
import { sourceToDom, fallbackCaretElement, deepestSrcEl } from '../caret'

export function clearImeOverlay(clearComposingClass = true): void {
  overlayState.imePendingText = ''
  overlayState.imePendingAt = 0
  overlayState.imeComposingText = ''
  overlayState.imeComposingAt = 0
  preeditEl.hidden = true
  if (preeditText.length) preeditText.data = ''
  preeditEl.classList.remove('pending')
  proxy.ta.style.width = '1px'
  if (clearComposingClass) caretEl.classList.remove('composing')
}

/** 确认后立刻画待落盘字（与当前 DOM 对齐的 paintBase 上定位）。 */
export function setPendingFromCommit(value: string): void {
  const baseNorm = normalizeSource(overlayState.paintBaseRaw || editorState.activeRaw)
  // 组字中 value 尾部是预编辑，只把组字起点之前的当成已确认。
  const committed = proxy.ime.isComposing ? value.slice(0, proxy.ime.composeStart) : value
  const d = diff(baseNorm, committed)
  if (!d || !d.text) {
    if (!proxy.ime.isComposing) {
      overlayState.imePendingText = ''
      overlayState.imePendingAt = 0
      overlayState.imeComposingText = ''
    }
    drawCaret()
    return
  }
  overlayState.imePendingText = d.text
  overlayState.imePendingAt = d.start
  if (!proxy.ime.isComposing) overlayState.imeComposingText = ''
  if (!proxy.ime.isComposing) caretEl.classList.remove('composing')
  drawCaret()
}

export function flushDeferredPatch(): void {
  const out = overlayState.deferredPatch
  if (!out || proxy.ime.isComposing) return
  overlayState.deferredPatch = null
  if (out.full) {
    editorState.v.setBlocks(out.meta)
  } else {
    editorState.v.patchBlocks(out.win_from, out.html)
    if (out.defs_changed) void editorState.v.refreshMounted()
  }
  overlayState.paintBaseRaw = editorState.activeRaw
  // 可能已有下一笔确认字的 pending：按当前 value 重算，勿直接清空。
  if (proxy.ta.value !== normalizeSource(overlayState.paintBaseRaw)) {
    setPendingFromCommit(proxy.ta.value)
  } else {
    clearImeOverlay(false)
    scheduleDrawCaret()
  }
}

/**
 * 代理框 / 幽灵字跟**光标所在元素**的字体对齐（标题 26px/粗体、行内粗体、代码等），
 * 不是块外壳 .blk（它只继承 body 15px）——否则标题里组字时预编辑只有 15px，宽度/候选窗/光标全偏。
 */
export function syncProxyFont(blk: HTMLElement, src: string, off: number): void {
  let host: Element | null = null
  const pos = sourceToDom(blk, src, off)
  if (pos) {
    const n: Node = pos.node
    host = n.nodeType === Node.TEXT_NODE ? n.parentElement : n instanceof Element ? n : null
  }
  if (!host) host = fallbackCaretElement(blk, off) ?? deepestSrcEl(blk, off) ?? blk
  const cs = getComputedStyle(host)
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`
  // 搜狗在 WKWebView 持有 marked text 时，保持原生输入框的排版和锚点不变。
  if (!proxy.ime.isComposing || !document.documentElement.classList.contains('md-webkit')) {
    proxy.ta.style.font = font
    proxy.ta.style.letterSpacing = cs.letterSpacing
  }
  preeditEl.style.font = font
  preeditEl.style.letterSpacing = cs.letterSpacing
}
