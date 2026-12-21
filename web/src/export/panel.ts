import { openModal } from '../ui/modal'

/** 导出面板（HTML / PDF / PNG）。 */
export function createExportPanel(onPick: (kind: 'html' | 'pdf' | 'png' | 'docx') => void) {
  const el = document.createElement('div')
  el.id = 'export-panel'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  el.setAttribute('aria-labelledby', 'export-panel-title')
  let dispose: (() => void) | null = null
  const box = document.createElement('div')
  box.className = 'settings-box'
  const title = document.createElement('div')
  title.className = 'panel-title'
  title.id = 'export-panel-title'
  title.textContent = '导出'
  box.appendChild(title)
  const desc = document.createElement('div')
  desc.className = 'settings-sub'
  desc.textContent =
    '导出 PDF 带当前配色、标题和目录（macOS 经系统打印面板选「存储为 PDF」，Windows/Linux 直接写文件）；HTML 自包含：内联样式/字体与本地图片，公式 KaTeX、图表 SVG。打印走系统对话框。'
  box.appendChild(desc)
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  const mk = (label: string, kind: 'html' | 'pdf' | 'png' | 'docx') => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.onclick = () => {
      hide()
      onPick(kind)
    }
    actions.appendChild(b)
  }
  mk('导出 HTML', 'html')
  mk('导出 PDF', 'pdf')
  mk('导出 PNG', 'png')
  mk('导出 Word', 'docx')
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  close.onclick = () => hide()
  actions.appendChild(close)
  box.appendChild(actions)
  el.appendChild(box)
  el.onclick = (e) => {
    if (e.target === el) hide()
  }
  function hide(): void {
    if (el.hidden) return
    el.hidden = true
    const d = dispose
    dispose = null
    d?.()
  }
  return {
    el,
    show(): void {
      if (!el.hidden) return
      el.hidden = false
      dispose = openModal(el, hide)
    },
    close(): void {
      hide()
    },
    get visible(): boolean {
      return !el.hidden
    },
  }
}
