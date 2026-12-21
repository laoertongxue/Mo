import { cur } from '../documents/session'
import { editorState } from './session'

export function wireFrontMatter(el: HTMLElement, index: number): void {
  if (!el.querySelector('.md-fm') || el.querySelector('.fm-toggle')) return
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'fm-toggle'
  const open = cur()?.fmOpen ?? false
  btn.textContent = open ? '收起文件开头' : '文件开头'
  btn.title = '这段写在文件里，导出时会带上。'
  el.classList.toggle('fm-collapsed', !open)
  editorState.v.setFrontMatterOpen(open)
  btn.onclick = (e) => {
    e.preventDefault()
    e.stopPropagation()
    const next = el.classList.contains('fm-collapsed')
    const t = cur()
    if (t) t.fmOpen = next
    el.classList.toggle('fm-collapsed', !next)
    editorState.v.setFrontMatterOpen(next)
    btn.textContent = next ? '收起文件开头' : '文件开头'
    const live = Number((el.closest('.blk') as HTMLElement | null)?.dataset.index ?? index)
    if (Number.isFinite(live)) editorState.v.remeasure(live)
  }
  el.prepend(btn)
  editorState.v.remeasure(index)
}
