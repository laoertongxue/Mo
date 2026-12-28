import { openModal } from './ui/modal.ts'

/** 按一、二级标题分页。长页可在正文内滚动，翻页和退出始终留在视口内。 */
export type PresentSlide = {
  title: string
  body: string
  block: number
  render?: (target: HTMLElement) => Promise<void>
}

export type PresentView = {
  el: HTMLElement
  open: (slides: PresentSlide[]) => void
  close: () => void
  get visible(): boolean
}

export function createPresentView(): PresentView {
  const el = document.createElement('div')
  el.id = 'present-view'
  el.setAttribute('aria-label', '演示模式')
  el.hidden = true
  el.innerHTML = `
    <div class="present-stage" tabindex="0" role="region" aria-label="演示正文">
      <h1 class="present-title"></h1>
      <div class="present-body"></div>
    </div>
    <footer class="present-foot">
      <progress aria-label="演示进度"></progress>
      <button type="button" data-prev aria-label="上一页" title="上一页（←）">←</button>
      <span class="present-idx" aria-live="polite" aria-atomic="true"></span>
      <button type="button" data-next aria-label="下一页" title="下一页（→）">→</button>
      <button type="button" class="mode-view-close" title="退出演示（Esc 或 F5）">退出演示</button>
    </footer>
  `
  document.body.appendChild(el)
  const stage = el.querySelector<HTMLElement>('.present-stage')!
  const progress = el.querySelector('progress')!
  const prev = el.querySelector<HTMLButtonElement>('[data-prev]')!
  const next = el.querySelector<HTMLButtonElement>('[data-next]')!
  let dispose: (() => void) | null = null
  function close() {
    el.hidden = true
    slides = []
    body.textContent = title.textContent = ''
    dispose?.()
    dispose = null
  }
  el.querySelector<HTMLButtonElement>('.mode-view-close')!.onclick = close
  prev.onclick = () => move(-1)
  next.onclick = () => move(1)
  const title = el.querySelector<HTMLElement>('.present-title')!
  const body = el.querySelector<HTMLElement>('.present-body')!
  const idx = el.querySelector<HTMLElement>('.present-idx')!
  let slides: PresentSlide[] = []
  let i = 0

  function paint(): void {
    const s = slides[i]
    if (!s) return
    progress.max = slides.length
    progress.value = i + 1
    const focused = document.activeElement
    prev.disabled = i === 0
    next.disabled = i === slides.length - 1
    if ((focused === prev && prev.disabled) || (focused === next && next.disabled)) stage.focus()
    stage.scrollTop = 0
    title.textContent = s.title || '（无标题）'
    // 每次翻页换一个容器，过期的图表或公式只能完成在已分离的旧节点上。
    if (s.render) {
      const page = document.createElement('div')
      page.className = 'present-page'
      page.setAttribute('aria-busy', 'true')
      body.replaceChildren(page)
      void s.render(page).catch(() => {
        if (page.isConnected) body.textContent = s.body
      }).finally(() => page.removeAttribute('aria-busy'))
    } else body.textContent = s.body
    idx.textContent = `${i + 1} / ${slides.length}`
  }

  function move(delta: number): void {
    if (!slides.length) return
    if (!slides[i + delta]) return
    i += delta
    paint()
  }

  el.addEventListener('keydown', (e) => {
    if (el.hidden || e.isComposing || e.keyCode === 229) return
    if (e.key === 'F5') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (e.key === ' ' && e.target !== stage) return
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      i = 0
      paint()
    } else if (e.key === 'End') {
      e.preventDefault()
      i = slides.length - 1
      paint()
    }
  })

  stage.addEventListener('click', (e) => {
    if (!window.getSelection()?.isCollapsed || e.detail === 0) return
    if ((e.target as Element).closest('pre,table,details,video,a')) return
    const rect = stage.getBoundingClientRect()
    if (e.clientX > rect.left + rect.width * 0.55) move(1)
    else move(-1)
  })

  return {
    el,
    open(next) {
      slides = next.length
        ? next
        : [{ title: '开始书写', body: '加上一级或二级标题后，演示模式会按标题分页。', block: 0 }]
      i = 0
      el.hidden = false
      paint()
      dispose ??= openModal(el, close, stage)
    },
    close,
    get visible() {
      return !el.hidden
    },
  }
}

/** 从全文 + 大纲切幻灯片：每个 h1/h2 一页，正文取到下一标题前。 */
export function slidesFromDoc(
  text: string,
  outline: { level: number; text: string; u16_start: number; block: number }[],
): PresentSlide[] {
  const heads = outline.filter((o) => o.level <= 2)
  if (heads.length === 0) return []
  const out: PresentSlide[] = []
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i]!
    const start = h.u16_start
    const end = i + 1 < heads.length ? heads[i + 1]!.u16_start : text.length
    const chunk = text.slice(start, end)
    const lines = chunk.split(/\r?\n/).slice(1)
    // setext 标题：标题下一行的 === / --- 是下划线，不是正文。
    if (lines[0] && /^[ \t]*(?:=+|-+)[ \t]*$/.test(lines[0])) lines.shift()
    const body = lines.join('\n').replace(/^#+\s+/gm, '').trim()
    out.push({ title: h.text, body, block: h.block })
  }
  return out
}
