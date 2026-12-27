/** 拖动只做临时预览。松手先恢复原样，确认成功后由编辑结果重新渲染。 */
export function trackWidthDrag(
  down: PointerEvent, target: HTMLElement, min: number, max: number, commit: (width: number) => void,
): void {
  if (down.button !== 0) return
  down.preventDefault()
  down.stopPropagation()
  const original = target.style.width
  const start = target.getBoundingClientRect().width
  const width = (e: PointerEvent) => Math.min(max, Math.max(min, Math.round(start + e.clientX - down.clientX)))
  const move = (e: PointerEvent) => {
    if (e.pointerId === down.pointerId) target.style.width = `${width(e)}px`
  }
  const restore = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('blur', restore)
    target.style.width = original
  }
  const cancel = (e: PointerEvent) => {
    if (e.pointerId === down.pointerId) restore()
  }
  const up = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return
    restore()
    if (!target.isConnected || Math.abs(e.clientX - down.clientX) < 4 || Math.abs(width(e) - start) < 4) return
    commit(width(e))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('blur', restore)
}
