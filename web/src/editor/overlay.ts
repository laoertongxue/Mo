import { drawCaret } from './actions'
import { caretEl } from '../app/dom'
import type { EditOut } from '../app/types'

export const overlayState = {
  /** 已确认、等 patch 的实心字（空 = 无）。 */
  imePendingText: '',
  /** pending 在 paintBase 规范化源码上的起点。 */
  imePendingAt: 0,
  /** 组字中的预编辑串（空 = 未组字）。 */
  imeComposingText: '',
  /** 预编辑起点（无 pending 时）；有 pending 时组字接在 pending 后。 */
  imeComposingAt: 0,
  /**
   * 与当前活动块 DOM 对齐的源码。组字/pending 定位必须用它，
   * 不能用已超前的 activeRaw（否则 sourceToDom 对不上旧 DOM）。
   */
  paintBaseRaw: '',
  /** 组字期推迟的 DOM 补丁（避免候选窗被 innerHTML 抖掉）。 */
  deferredPatch: null as EditOut | null,
  /** 上一帧光标几何：patch 瞬间映射失败时不 display:none，避免丢光标/闪烁重置。 */
  lastCaretGeom: null as { left: number; top: number; height: number } | null,
  /** 量不到光标时只再约一帧，第二帧仍没有就收起，不循环重试。 */
  caretMissPending: false,
}
let caretSteadyTimer = 0
let caretRaf = 0
let afterCaret: (() => void) | undefined

export function holdCaretSteady(): void {
  if (!caretEl.classList.contains('steady')) caretEl.classList.add('steady')
  if (caretSteadyTimer) clearTimeout(caretSteadyTimer)
  caretSteadyTimer = window.setTimeout(() => {
    caretSteadyTimer = 0
    caretEl.classList.remove('steady')
  }, 320)
}

export function cancelCaretFrame(): void {
  if (caretRaf) cancelAnimationFrame(caretRaf)
  caretRaf = 0
  afterCaret = undefined
}

/** WebKit 可能长时间暂停后台帧。只保留一次绘制和最新的落点检查。 */
export function scheduleDrawCaret(after?: () => void): void {
  if (after) afterCaret = after
  if (caretRaf) return
  caretRaf = requestAnimationFrame(() => {
    caretRaf = 0
    const check = afterCaret
    afterCaret = undefined
    drawCaret()
    check?.()
  })
}

export function imeOverlayText(): string {
  return overlayState.imePendingText + overlayState.imeComposingText
}

export function imeOverlayAt(): number {
  return overlayState.imePendingText ? overlayState.imePendingAt : overlayState.imeComposingAt
}

export function imeHasOverlay(): boolean {
  return !!(overlayState.imePendingText || overlayState.imeComposingText)
}
