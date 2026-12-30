import { paintTableCell, syncImeStrip, drawSpan } from './actions'
import { proxy } from './instance'
import { isInlineMarkEl, srcRange, deepestSrcEl, caretRect } from '../caret'
import { replaceWithReveal } from '../inline-reveal'
import { configState } from '../settings/preferences'
import { editorState } from './session'
import { imeHasOverlay, imeOverlayText, overlayState, imeOverlayAt, holdCaretSteady } from './overlay'
import { projectVisible } from '../caret-project'
import { readOnly, keepTypewriter } from './modes'
import { content, overlay, preeditEl, preeditText, caretEl } from '../app/dom'
import { normToRaw, normalizeSource } from '../proxy'
import { syncProxyFont } from './composition'
import { tableEmptyCellRect } from '../table-dom'
import { proxyAnchorFor } from '../ime-overlay'
import { cur } from '../documents/session'
import { timing } from './timing'

/** 高级模式下可展开行内标记，默认保持渲染好的文字。 */
let revealEl: HTMLElement | null = null
let revealHtml = ''
let revealRaw = ''
let revealBlock = -1

export function clearInlineReveal(): void {
  if (!revealEl) return
  if (revealEl.isConnected) {
    revealEl.innerHTML = revealHtml
    revealEl.classList.remove('md-inline-reveal')
  }
  revealEl = null
  revealHtml = ''
  revealRaw = ''
  revealBlock = -1
}

/** 展开：html 里所有 Markdown 语法（含内层 `**`、`*`、`` ` ``、`[`/`](url)`）都进 `.md-mark`；
 *  内层行内格式元素（em/strong/code/del/a/mark）保留原节点递归展开；实体/转义按可见文本显示。 */
function applyInlineReveal(el: HTMLElement, raw: string, r: { s: number; e: number }): void {
  const inner: Element[] = []
  for (const c of Array.from(el.querySelectorAll('[data-src]'))) {
    if (!isInlineMarkEl(c)) continue
    const cr = srcRange(c)
    if (!cr || cr.s < r.s || cr.e > r.e || (cr.s === r.s && cr.e === r.e)) continue
    inner.push(c)
  }
  replaceWithReveal(el, raw, inner, r.s)
}

// “链接”命令会把输入点放进 ](地址) 内。编辑地址时须能看见输入，点入链接文字仍保持折叠。
function inLinkDestination(): boolean {
  const { activeRaw, caretRaw, activeBlock, v } = editorState
  if (caretRaw < 2 || !activeRaw.includes('](')) return false
  const blk = v.nodeAt(activeBlock)
  const el = blk && deepestSrcEl(blk, caretRaw)
  if (!el || el.tagName !== 'A') return false
  const r = srcRange(el)
  return !!r && caretRaw < r.e && activeRaw.lastIndexOf('](', caretRaw - 2) >= r.s
}

/** @returns 是否改动了 DOM（调用方需在改动后重测光标）。 */
function syncInlineReveal(): boolean {
  const { revealInlineMarks, foldMarks } = configState.prefs
  if (editorState.wholeDoc || editorState.activeBlock < 0 || editorState.viewMode === 'source' ||
      proxy.ime.isComposing || imeHasOverlay() || (!revealInlineMarks && !inLinkDestination())) {
    if (revealEl) {
      clearInlineReveal()
      return true
    }
    return false
  }
  if (revealInlineMarks && foldMarks === false && revealEl?.isConnected && revealBlock === editorState.activeBlock) return false
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  if (!blk) {
    if (revealEl) {
      clearInlineReveal()
      return true
    }
    return false
  }
  if (revealBlock >= 0 && revealBlock !== editorState.activeBlock) {
    clearInlineReveal()
  }
  // 已展开：只要光标还在同一个展开元素的源码区间内（含内层 em/strong/code），就保持外层展开。
  // 否则光标移进内层子元素时 deepestSrcEl 会切到子元素，外层标记瞬间收起/只剩内层标记。
  if (revealEl && revealEl.isConnected && revealBlock === editorState.activeBlock) {
    const rr = srcRange(revealEl)
    if (rr && editorState.caretRaw >= rr.s && editorState.caretRaw < rr.e) {
      const raw = editorState.activeRaw.slice(rr.s, rr.e)
      if (raw !== revealRaw) {
        revealRaw = raw
        applyInlineReveal(revealEl, raw, rr)
        return true
      }
      return false
    }
    clearInlineReveal()
    return true
  }
  const el = deepestSrcEl(blk, editorState.caretRaw)
  if (!el || el === blk || !isInlineMarkEl(el)) {
    if (revealEl) {
      clearInlineReveal()
      return true
    }
    return false
  }
  const r = srcRange(el)
  // data-src 是半开区间 [s, e)：光标落在 e 上 = 已离开，必须收起。
  if (!r || editorState.caretRaw < r.s || editorState.caretRaw >= r.e) {
    if (revealEl) {
      clearInlineReveal()
      return true
    }
    return false
  }
  const raw = editorState.activeRaw.slice(r.s, r.e)
  // 没有可见文字（纯图/空链接）或源码里根本没有可展开的标记（`raw === 可见文本`）→ 不展开。
  const visible = projectVisible(raw).text
  if (!visible || raw === visible) {
    if (revealEl) {
      clearInlineReveal()
      return true
    }
    return false
  }
  clearInlineReveal()
  revealEl = el as HTMLElement
  revealHtml = el.innerHTML
  revealRaw = raw
  revealBlock = editorState.activeBlock
  el.classList.add('md-inline-reveal')
  applyInlineReveal(el as HTMLElement, raw, r)
  return true
}

/** 画光标，并把代理 textarea 挪到光标处（IME 候选窗的锚点）。 */
export function drawCaret(fromRetry = false) {
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  // 只给普通文本加笔锋，保持表格、代码、公式和选区的原始插入边界。
  const tail = editorState.atDocumentEnd
  const prose = blk?.firstElementChild?.matches('p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol')
  caretEl.classList.toggle('ink-nib', tail || !!prose || (editorState.wholeDoc && editorState.v?.metaCount() === 0))
  if ((tail || (editorState.wholeDoc && editorState.v?.metaCount() === 0)) && editorState.viewMode !== 'source' && !readOnly) {
    // 新段没有 DOM。用末块实际底边定位光标、预编辑文字和 IME 候选框。
    const style = getComputedStyle(content)
    const height = parseFloat(style.getPropertyValue('--md-font-size')) * 1.3 || 22
    const host = overlay.getBoundingClientRect()
    const last = tail ? editorState.v.blockFrame(editorState.activeBlock - 1) : null
    const gap = tail ? cur()?.paragraphEnd?.gap : undefined
    const next = gap && editorState.v.nodeAt(gap.index)
    const top = gap && next
      ? next.getBoundingClientRect().top - host.top + gap.row * parseFloat(getComputedStyle(next).paddingTop) /
        (editorState.v.metaAt(gap.index)?.blank_offsets?.length || 1) + 4
      : last ? last.top + last.height + 4 : 4
    overlayState.lastCaretGeom = null
    if (!proxy.ime.isComposing) {
      proxy.ta.style.font = preeditEl.style.font = 'var(--md-font-size)/var(--md-line-h) var(--md-body-font, var(--md-font))'
      proxy.ta.style.letterSpacing = preeditEl.style.letterSpacing = 'normal'
    }
    const text = imeOverlayText()
    preeditEl.hidden = !text
    if (preeditText.data !== text) preeditText.data = text
    Object.assign(preeditEl.style, { left: '16px', top: top + 'px', height: height + 'px', lineHeight: height + 'px' })
    const left = 16 + (text ? preeditEl.offsetWidth : 0)
    Object.assign(caretEl.style, { display: 'block', left: left + 'px', top: top + 'px', height: height + 'px' })
    const fixed = proxy.ime.isComposing && document.documentElement.classList.contains('md-webkit')
    proxy.place(new DOMRect(host.left + (fixed ? 16 : left), host.top + top, 1, height), host)
    return
  }
  // Mermaid 的按钮与 SVG 标签没有对应的正文偏移。
  if (!blk || editorState.wholeDoc || blk.querySelector(':scope > .md-mermaid, img[data-image-align]')) {
    clearInlineReveal()
    caretEl.style.display = 'none'
    overlayState.lastCaretGeom = null
    preeditEl.hidden = true
    paintTableCell()
    syncImeStrip()
    return
  }
  // 组字/pending 时 DOM 可能尚未含新字，必须用 paintBase 定位。
  const overlayPaint = imeHasOverlay()
  // 按高级设置同步行内标记，须在测光标前完成。
  if (!overlayPaint) syncInlineReveal()
  else if (revealEl) clearInlineReveal()
  const srcForCaret = overlayPaint ? overlayState.paintBaseRaw || editorState.activeRaw : editorState.activeRaw
  const offForCaret = overlayPaint
    ? normToRaw(srcForCaret, Math.min(imeOverlayAt(), normalizeSource(srcForCaret).length))
    : editorState.caretRaw
  // 字体按光标所在元素（标题/行内粗体/代码）同步，须在测预编辑宽度前完成。
  syncProxyFont(blk, srcForCaret, offForCaret)
  // 组字期禁止改 DOM（零宽探针会抖候选窗）。空 raw HTML 格（加行后的新格）直接用该格矩形，避免映射到别格文字。
  const rect =
    tableEmptyCellRect(blk, srcForCaret, offForCaret) ?? caretRect(blk, srcForCaret, offForCaret, !overlayPaint)
  const host = overlay.getBoundingClientRect()
  const gap = 1
  if (!rect) {
    // 保留上一帧几何，勿 display:none（会丢光标并重启闪烁）。
    if (overlayState.lastCaretGeom) {
      caretEl.style.display = 'block'
      caretEl.style.left = `${overlayState.lastCaretGeom.left}px`
      caretEl.style.top = `${overlayState.lastCaretGeom.top}px`
      caretEl.style.height = `${overlayState.lastCaretGeom.height}px`
      holdCaretSteady()
      proxy.ta.style.width = '1px'
      proxy.place(
        new DOMRect(
          host.left + overlayState.lastCaretGeom.left,
          host.top + overlayState.lastCaretGeom.top,
          1,
          overlayState.lastCaretGeom.height,
        ),
        host,
      )
    }
    if (!fromRetry) {
      if (!overlayState.caretMissPending) {
        overlayState.caretMissPending = true
        requestAnimationFrame(() => {
          overlayState.caretMissPending = false
          drawCaret(true)
        })
      }
    } else {
      caretEl.style.display = 'none'
    }
    if (!overlayPaint) preeditEl.hidden = true
    syncImeStrip()
    return
  }
  overlayState.caretMissPending = false
  const left = rect.left - host.left + gap
  const top = rect.top - host.top
  const height = Math.max(rect.height || 16, 14)

  // 待落盘实心字 + 组字幽灵：贴在插入点；光标画在文字**右侧**（不能叠在首字上）。
  if (overlayPaint) {
    const text = imeOverlayText()
    preeditEl.hidden = false
    preeditEl.classList.toggle('pending', !!overlayState.imePendingText && !overlayState.imeComposingText)
    if (preeditText.data !== text) preeditText.data = text
    preeditEl.style.left = `${left}px`
    preeditEl.style.top = `${top}px`
    preeditEl.style.height = `${height}px`
    preeditEl.style.lineHeight = `${height}px`
    const w = Math.max(preeditEl.offsetWidth, 8)
    caretEl.style.display = 'block'
    caretEl.style.left = `${left + w}px`
    caretEl.style.top = `${top}px`
    caretEl.style.height = `${height}px`
    overlayState.lastCaretGeom = { left: left + w, top, height }
    holdCaretSteady()
    // 候选窗锚点：WebKit 组字期固定代理框（挪动会打断 Sogou marked text），其它平台/非组字跟到预编辑末尾。
    const webkit = document.documentElement.classList.contains('md-webkit')
    const anchor = proxyAnchorFor(rect, height, w, proxy.ime.isComposing, webkit)
    proxy.ta.style.width = `${anchor.width}px`
    proxy.place(new DOMRect(anchor.left, anchor.top, anchor.width, anchor.height), host)
  } else {
    preeditEl.hidden = true
    if (preeditText.length) preeditText.data = ''
    preeditEl.classList.remove('pending')
    caretEl.style.display = 'block'
    caretEl.style.left = `${left}px`
    caretEl.style.top = `${top}px`
    caretEl.style.height = `${height}px`
    overlayState.lastCaretGeom = { left, top, height }
    holdCaretSteady()
    proxy.ta.style.width = '1px'
    proxy.place(new DOMRect(rect.left + gap, rect.top, 1, height), host)
  }

  // 定位偏差：代理 textarea vs 渲染层 caret（组字期比的是末尾锚点）。
  if (timing.measureCaret) {
    const ta = proxy.ta.getBoundingClientRect()
    const caretBox = caretEl.getBoundingClientRect()
    timing.caretDev = {
      dx: Math.abs(ta.left - caretBox.left),
      dy: Math.abs(ta.top - caretBox.top),
    }
  }
  paintTableCell()
  syncImeStrip()
  void drawSpan()
  keepTypewriter(rect)
}
