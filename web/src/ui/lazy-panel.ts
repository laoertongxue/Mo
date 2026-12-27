/** 只有主动使用才创建并挂载一次。焦点判断、Esc 和切换文稿不能触发初始化。 */
export function lazyPanel<T extends { el: HTMLElement }>(create: () => T) {
  let panel: T | undefined
  return {
    get current() { return panel },
    get visible() { return !!panel && !panel.el.hidden },
    get(): T {
      if (!panel) {
        const next = create()
        document.body.appendChild(next.el)
        panel = next
      }
      return panel
    },
  }
}
