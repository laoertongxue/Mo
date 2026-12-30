import { content, scroller } from '../app/dom'
import { KIND } from '../virtual'
import { editorState } from './session'
import { imageSizeable, type ImageAction, type ImageLayout } from './image-layout'

export const imageMime = 'application/x-mo-image'

type Controls = {
  down?: MouseEvent
  image: HTMLImageElement
  layout: ImageLayout
  signal: AbortSignal
  current: () => boolean
  run: (action: ImageAction) => void
}

function resizeImage({ image, layout, signal, current, run }: Controls, down: PointerEvent) {
  if (down.button !== 0 || !current()) return
  down.preventDefault()
  down.stopPropagation()
  const factor = layout.align === 'right' ? -1 : layout.align === 'center' ? 2 : 1
  const original = image.style.width
  const feedback = document.createElement('output')
  feedback.className = 'image-size-feedback'
  feedback.style.left = down.clientX + 'px'
  feedback.style.top = down.clientY + 'px'
  document.body.append(feedback)
  const start = image.getBoundingClientRect().width
  const block = image.closest<HTMLElement>('.blk')!
  const style = getComputedStyle(block)
  const max = Math.min(1600, block.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
  const size = (e: PointerEvent) => Math.max(32, Math.min(max, Math.round(start + factor * (e.clientX - down.clientX))))
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const restore = () => {
    controller.abort()
    image.style.width = original
    feedback.remove()
    signal.removeEventListener('abort', restore)
  }
  signal.addEventListener('abort', restore, { once: true })
  window.addEventListener('blur', restore, options)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); restore() }
  }, { ...options, capture: true })
  window.addEventListener('pointercancel', e => { if (e.pointerId === down.pointerId) restore() }, options)
  window.addEventListener('pointermove', e => {
    if (e.pointerId !== down.pointerId || !current()) return
    const width = size(e)
    image.style.width = width + 'px'
    feedback.value = width + ' px'
    feedback.style.left = Math.max(8, Math.min(window.innerWidth - 92, e.clientX + 12)) + 'px'
    feedback.style.top = Math.max(8, e.clientY - 38) + 'px'
  }, options)
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== down.pointerId) return
    restore()
    if (current() && Math.abs(e.clientX - down.clientX) >= 4 && Math.abs(size(e) - start) >= 4) run({ width: size(e) })
  }, options)
}

// 只接受本次选择发起的拖动。序号来自当前虚拟块，绝不信任外部拖入的文本或路径。
function wireImageDrag(grip: HTMLElement, from: number, { down, image, signal, current, run }: Controls) {
  const line = document.createElement('div')
  line.className = 'image-drop-line'
  const bar = grip.parentElement!
  let dragging = false
  const finish = () => {
    dragging = false
    line.remove()
    bar.classList.remove('image-dragging')
  }
  const start = (e: DragEvent) => {
    if (!current() || !e.dataTransfer) return e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.clearData()
    e.dataTransfer.setData(imageMime, String(from))
    e.dataTransfer.effectAllowed = 'move'
    dragging = true
    bar.classList.add('image-dragging')
  }
  for (const el of [grip, image]) {
    el.addEventListener('dragstart', start, { signal })
    el.addEventListener('dragend', finish, { signal })
  }
  signal.addEventListener('abort', finish, { once: true })
  window.addEventListener('blur', finish, { signal })
  scroller.addEventListener('dragleave', e => {
    if (!scroller.contains(e.relatedTarget as Node | null)) line.remove()
  }, { signal })
  const locate = (e: MouseEvent) => {
    // WebKit 可能把松手派发给拖动源，鼠标最终坐标才是落点。
    const hit = e.type === 'dragover' || e.type === 'drop'
      ? e.target as Element : document.elementFromPoint(e.clientX, e.clientY)
    if (!current() || !hit || !scroller.contains(hit)) return
    const v = editorState.v
    const n = v.metaCount()
    let block = hit.closest<HTMLElement>('.blk')
    if (!block) {
      const last = v.nodeAt(n - 1)
      if (last && e.clientY >= last.getBoundingClientRect().bottom) block = last
      else {
        const first = v.nodeAt(0)
        if (first && e.clientY <= first.getBoundingClientRect().top) block = first
      }
    }
    if (!block || !content.contains(block)) return
    const index = Number(block.dataset.index)
    if (!Number.isInteger(index) || v.nodeAt(index) !== block) return
    const r = block.getBoundingClientRect()
    const after = e.clientY >= r.top + r.height / 2
    const slot = index + Number(after)
    if (slot === from || slot === from + 1 || (slot === 0 && v.metaAt(0)?.front_matter)) return
    // 末尾未闭合的围栏或 HTML 块可能吞下图片。
    const kind = v.metaAt(n - 1)?.kind
    if (slot === n && (kind === KIND.CODE || kind === KIND.HTML && !block.querySelector('img[data-image-align]'))) return
    return { slot, x: r.left, y: after ? r.bottom : r.top, width: r.width }
  }
  const show = (p: ReturnType<typeof locate>) => {
    if (!p) return line.remove()
    line.style.left = p.x + 'px'
    line.style.top = p.y + 'px'
    line.style.width = p.width + 'px'
    if (!line.isConnected) document.body.append(line)
  }
  const commit = (p: ReturnType<typeof locate>) => {
    finish()
    if (!p) return
    const v = editorState.v
    const slot = p.slot === v.metaCount() ? 'end' : v.metaAt(p.slot)?.u16_start
    if (slot != null) run({ slot })
  }
  // WebKit 和浏览器有时直接接管图片拖放。用首次按下时的坐标跟踪站内移动，
  // 点选不改文稿，越过阈值才显示落点，松手在正文以外或失焦均取消。
  function press(e: MouseEvent) {
    if (e.button !== 0 || !current()) return
    e.preventDefault()
    const session = new AbortController()
    const opts = { capture: true, signal: session.signal }
    let moved = false
    const cancel = () => {
      session.abort()
      signal.removeEventListener('abort', cancel)
      finish()
    }
    signal.addEventListener('abort', cancel, { once: true })
    window.addEventListener('blur', cancel, { signal: session.signal })
    window.addEventListener('pointercancel', cancel, opts)
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && moved) { event.preventDefault(); event.stopPropagation(); cancel() }
    }, opts)
    const track = (move: MouseEvent) => {
      if (!current()) return cancel()
      if (Math.hypot(move.clientX - e.clientX, move.clientY - e.clientY) < 5 && !moved) return
      moved = true
      bar.classList.add('image-dragging')
      show(locate(move))
    }
    window.addEventListener('pointermove', track, opts)
    window.addEventListener('mousemove', track, opts)
    const release = (up: MouseEvent) => {
      // 触控板很快划过时也可能只有按下和松开，没有中间的移动事件。
      const displaced = Math.hypot(up.clientX - e.clientX, up.clientY - e.clientY) >= 5
      const dest = (moved || displaced) && current() ? locate(up) : undefined
      cancel()
      if (dest) commit(dest)
    }
    window.addEventListener('pointerup', release, opts)
    window.addEventListener('mouseup', release, opts)
  }
  if (down) press(down)
  grip.addEventListener('mousedown', press, { signal })
  const drag = (e: DragEvent) => {
    const data = e.dataTransfer
    if (!dragging || !data?.types.includes(imageMime)) return
    e.preventDefault()
    e.stopPropagation()
    const point = locate(e)
    if (e.type === 'drop') {
      commit(data.getData(imageMime) === String(from) ? point : undefined)
    } else {
      data.dropEffect = point ? 'move' : 'none'
      show(point)
    }
  }
  document.addEventListener('dragover', drag, { capture: true, signal })
  document.addEventListener('drop', drag, { capture: true, signal })
}

export function imageControls(bar: HTMLElement, index: number, controls: Controls) {
  const { layout, run } = controls
  const grip = document.createElement('span')
  grip.className = 'image-grip'
  grip.textContent = '⠿ 拖动'
  grip.title = '拖动图片到段落上方或下方'
  grip.draggable = false
  bar.append(grip)
  wireImageDrag(grip, index, controls)
  for (const [align, label] of [['left', '靠左'], ['center', '居中'], ['right', '靠右']] as const) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.imageAlign = align
    button.textContent = label
    button.title = '图片' + label
    button.setAttribute('aria-pressed', String(layout.align === align))
    button.onclick = () => { if (align !== layout.align) run({ align }) }
    bar.append(button)
  }
  if (!imageSizeable(layout)) return null
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.dataset.imageSize = 'reset'
  reset.textContent = '原尺寸'
  reset.disabled = !layout.width && !controls.image.hasAttribute('width')
  reset.title = '移除指定宽度，按原图大小显示'
  reset.onclick = () => run({ width: null })
  bar.append(reset)
  return (down: PointerEvent) => resizeImage(controls, down)
}
