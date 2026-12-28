const UPLOAD_STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  signing: '准备上传…',
  uploading: '上传中…',
  done: '已完成',
  error: '失败',
}

/** 上传队列面板（图片传到 S3 时的进度）。 */
export function createUploadPanel(onRetry?: (id: string) => void) {
  const el = document.createElement('div')
  el.id = 'upload-panel'
  el.hidden = true
  const title = document.createElement('div')
  title.className = 'panel-title upload-head'
  const titleText = document.createElement('span')
  titleText.textContent = '上传队列'
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'upload-close'
  close.textContent = '×'
  close.title = '关闭上传队列'
  close.setAttribute('aria-label', '关闭上传队列')
  close.onclick = () => (el.hidden = true)
  title.appendChild(titleText)
  title.appendChild(close)
  const list = document.createElement('div')
  list.className = 'upload-list'
  el.appendChild(title)
  el.appendChild(list)

  return {
    el,
    /** 更新队列：每项 {name, state, progress, error}。 */
    setTasks(tasks: { id?: string; name: string; state: string; progress: number; error?: string }[]): void {
      list.textContent = ''
      el.hidden = tasks.length === 0
      for (const t of tasks) {
        const row = document.createElement('div')
        row.className = 'upload-row'
        const n = document.createElement('span')
        n.className = 'upload-name'
        n.textContent = t.name
        n.title = t.name
        const s = document.createElement('span')
        s.className = 'upload-state' + (t.error ? ' err' : '')
        s.textContent = t.error
          ? `失败：${String(t.error).replace(/^Error:\s*/, '')}`
          : (UPLOAD_STATE_LABEL[t.state] ?? t.state)
        row.appendChild(n)
        s.title = s.textContent
        row.appendChild(s)
        if (t.state === 'error' && t.id && onRetry) {
          const retry = document.createElement('button')
          retry.type = 'button'
          retry.className = 'upload-retry'
          retry.textContent = '重试'
          retry.setAttribute('aria-label', `重试上传 ${t.name}`)
          retry.onclick = () => onRetry(t.id!)
          row.appendChild(retry)
        }
        list.appendChild(row)
      }
    },
  }
}
