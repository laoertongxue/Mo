import { openModal } from '../ui/modal'


export const formats = { html: 'HTML', pdf: 'PDF', png: 'PNG', docx: 'Word' }
export type ExportKind = keyof typeof formats

export function createExportPanel(onPick: (kind: ExportKind) => void) {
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
  const review = document.createElement('div')
  review.className = 'export-review'
  review.setAttribute('role','status')
  review.hidden = true
  box.append(review)
  const previews: string[] = []
  function clearReview() {
    review.replaceChildren()
    for (const url of previews) URL.revokeObjectURL(url)
    previews.length = 0
  }
  function compareImages(pair: [Blob, Blob]) {
    const row = document.createElement('div')
    row.className = 'review-images'
    pair.forEach((blob, i) => {
      const cell = document.createElement('span')
      const name = i ? '磁盘文件' : '编辑器预览'
      const image = document.createElement('img')
      const url = URL.createObjectURL(blob)
      previews.push(url)
      image.alt = name
      image.onerror = () => { cell.textContent = name + ' · 无法解码' }
      image.src = url
      cell.append(image, name)
      row.append(cell)
    })
    return row
  }
  const actions = document.createElement('div')
  actions.className = 'export-options'
  const mk = (kind: ExportKind, hint: string) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.format = kind
    const name = document.createElement('strong')
    name.textContent = '导出 ' + formats[kind]
    const detail = document.createElement('span')
    detail.textContent = hint
    b.append(name, detail)
    b.onclick = () => {
      hide()
      onPick(kind)
    }
    actions.appendChild(b)
  }
  mk('html', '独立网页，内嵌样式、图片、公式和图表')
  mk('pdf', document.documentElement.dataset.platform === 'macos'
    ? '按纸张和边距排版，在打印面板选「存储为 PDF」'
    : '按纸张和边距排版，保存为 PDF 文件')
  mk('png', '高清图片，长文自动分成多张')
  mk('docx', '可继续改稿 · 本地 PNG/JPEG 最多 20 张，每张不超过 8 MB')
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  close.onclick = () => hide()
  close.className = 'export-close'
  box.append(actions, close)
  el.appendChild(box)
  el.onclick = (e) => {
    if (e.target === el) hide()
  }
  function hide(): void {
    if (el.hidden) return
    el.hidden = true
    clearReview()
    const d = dispose
    dispose = null
    d?.()
  }
  return {
    el, review, actions, clearReview, compareImages,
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
