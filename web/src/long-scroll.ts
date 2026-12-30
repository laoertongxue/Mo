/** macOS 上保留系统滚动条和 scrollTop 坐标，只让窄滚动条参与整篇的分块合成。
 *  正文仍在原 scroller 内，选区、定位、拖动和输入法共用原来的坐标系。
 */
export function installLongScroll(scroller: HTMLElement, spacer: HTMLElement) {
  if (!document.documentElement.classList.contains('md-webkit')) return
  const host = document.createElement('div')
  host.className = 'long-scroll-host'
  const bar = document.createElement('div')
  bar.className = 'long-scroll-bar'
  bar.setAttribute('aria-label', '文稿滚动条')
  bar.tabIndex = 0
  const track = document.createElement('div')
  bar.append(track)
  host.append(bar)
  scroller.prepend(host)

  let enabled = false
  let mirrored = 0
  let remainder = 0
  function syncBar() {
    if (!enabled) return
    const top = scroller.scrollTop
    if (bar.scrollTop !== top) bar.scrollTop = top
    mirrored = bar.scrollTop
  }
  function layout() {
    const height = scroller.clientHeight
    // 用正文高度判定，避免滚动条本身影响阈值和切回短文时的滚动范围。
    const long = height > 0 && spacer.offsetHeight > Math.max(16000, 8 * height)
    if (enabled !== long) {
      enabled = long
      scroller.toggleAttribute('data-long-scroll', enabled)
      remainder = 0
    }
    if (!enabled) return
    bar.style.height = height + 'px'
    track.style.height = scroller.scrollHeight + 'px'
    syncBar()
  }
  // WebKit 会在当前尺寸通知期间再次观察隐藏/显示造成的几何变化。
  // 将读写合并到下一帧，避免同一轮 ResizeObserver 通知里改变滚动容器。
  let queued = false
  const schedule = () => {
    if (queued) return
    queued = true
    const update = () => {
      queued = false
      layout()
    }
    if (document.hidden) setTimeout(update, 50)
    else requestAnimationFrame(update)
  }
  // 虚拟高度直接写在 style 上，正文每次实测都可能改变它。仅观察容器尺寸，
  // 不在布局反馈回路里同时观察它和占位层。
  new ResizeObserver(schedule).observe(scroller)
  if (typeof MutationObserver !== 'undefined')
    new MutationObserver(schedule).observe(spacer, { attributes:true, attributeFilter:['style'] })
  scroller.addEventListener('scroll', syncBar, { passive: true })
  bar.addEventListener('scroll', () => {
    if (!enabled || bar.scrollTop === mirrored) return
    mirrored = bar.scrollTop
    scroller.scrollTop = mirrored
  }, { passive: true })
  scroller.addEventListener('wheel', e => {
    if (!enabled || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || !e.deltaY ||
        !e.cancelable || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
    // 代码、宽表、放大的图表以及其他嵌套滚动区先消费自己的滚动。
    for (let el = e.target as HTMLElement | null; el && el !== scroller; el = el.parentElement) {
      if (el === bar || el === track) return
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY) &&
          (e.deltaY > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0)) return
    }
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? scroller.clientHeight : 1
    const dy = e.deltaY * unit + remainder
    const pixels = Math.trunc(dy)
    remainder = dy - pixels
    if (pixels) scroller.scrollTop += pixels
  }, { passive: false })
  layout()
  return layout
}
