/** 打开在最上层的自绘模态层；设置页的 Tab 圈禁据此让路。 */
export const modalStack: HTMLElement[] = []

export const dialogIds = {
  dialogSeq: 0,
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

/**
 * 自绘模态弹层的共用最小行为：dialog 语义、初始焦点、Tab 圈禁、Esc 只关最上层、关闭归还焦点。
 * 返回清理函数，调用方在关闭时执行。
 */
export function openModal(el: HTMLElement, close: () => void, initial?: HTMLElement | null): () => void {
  const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
  modalStack.push(el)
  if (!el.hasAttribute('role')) el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  const focusables = (): HTMLElement[] =>
    [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (n) => n.offsetParent !== null || n.getClientRects().length > 0,
    )
  // 捕获阶段监听：先于 main.ts 的全局 Esc（document 冒泡），只关当前最上层。
  const onKey = (e: KeyboardEvent): void => {
    if (modalStack[modalStack.length - 1] !== el) return
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (e.key !== 'Tab') return
    const items = focusables()
    if (!items.length) return
    const first = items[0]!
    const last = items[items.length - 1]!
    const active = document.activeElement
    if (e.shiftKey && (active === first || !el.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !el.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }
  document.addEventListener('keydown', onKey, true)
  ;(initial ?? focusables()[0] ?? el).focus({ preventScroll: true })
  return () => {
    document.removeEventListener('keydown', onKey, true)
    const i = modalStack.indexOf(el)
    if (i >= 0) modalStack.splice(i, 1)
    const active = document.activeElement
    // 只在焦点还留在弹层（或因弹层移除掉回 body）时归还，别抢操作已移交的焦点。
    if (prev?.isConnected && (el.contains(active) || active === document.body || active === null)) {
      prev.focus({ preventScroll: true })
    }
  }
}
