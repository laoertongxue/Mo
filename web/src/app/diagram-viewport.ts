import { renderDiagram } from '../render-diagram'

function previewControls(box: HTMLElement, changed: () => void) {
  const svg = box.querySelector('svg')
  if (!svg) return
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'diagram-zoom'
  toggle.textContent = '放大'
  toggle.title = '放大图表，滚动查看细节'
  toggle.setAttribute('aria-pressed', 'false')
  toggle.onmousedown = event => event.stopPropagation()
  toggle.onclick = event => {
    event.stopPropagation()
    const zoom = box.classList.toggle('diagram-expanded')
    toggle.textContent = zoom ? '还原' : '放大'
    toggle.title = zoom ? '恢复适合正文宽度' : '放大图表，滚动查看细节'
    toggle.setAttribute('aria-pressed', String(zoom))
    box.scrollLeft = 0
    changed()
  }
  box.prepend(toggle)
}

const MARGIN = 200
type Job = { near: boolean; queued: boolean; run: () => Promise<void> }

// 正文可提前挂载。只观察图表的源码框，长列表或引用内的图表也按自身位置判断。
export function diagramViewport(
  scroller: HTMLElement,
  waitForIdle: (current: () => boolean) => Promise<void>,
) {
  let tail = Promise.resolve()
  const jobs = new WeakMap<Element, Job>()
  const targets = new WeakMap<HTMLElement, HTMLElement[]>()
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const job = jobs.get(entry.target)
      if (!job) continue
      job.near = entry.isIntersecting
      if (!job.near || job.queued) continue
      job.queued = true
      tail = tail.then(job.run).catch(error => console.warn('图表渲染失败', error))
        .finally(() => { job.queued = false })
    }
  }, { root: scroller, rootMargin: `${MARGIN}px 0px` })

  function release(block: HTMLElement) {
    const list = targets.get(block)
    if (!list) return
    for (const target of list) {
      jobs.delete(target)
      observer.unobserve(target)
    }
    targets.delete(block)
  }

  function watch(block: HTMLElement, current: () => boolean, changed: () => void) {
    const list: HTMLElement[] = []
    for (const code of block.querySelectorAll<HTMLElement>('code.language-mermaid:not([data-md-enhanced])')) {
      const pre = code.parentElement?.tagName === 'PRE' ? code.parentElement : code
      pre.classList.add('md-mermaid-pending')
      pre.title = '点击在分栏中编辑图表源码'
      const ready = () => jobs.get(pre) === job && job.near && current() && block.contains(code)
      const job: Job = {
        near: false, queued: false,
        async run() {
          if (!ready()) return
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          await waitForIdle(ready)
          if (!ready()) return
          await renderDiagram(code, ready, box => previewControls(box, changed), waitForIdle)
          if (!current() || block.contains(code)) return
          observer.unobserve(pre)
          jobs.delete(pre)
          list.splice(list.indexOf(pre), 1)
          if (!list.length) targets.delete(block)
          changed()
        },
      }
      jobs.set(pre, job)
      list.push(pre)
      observer.observe(pre)
    }
    if (list.length) targets.set(block, list)
  }
  return { watch, release }
}
