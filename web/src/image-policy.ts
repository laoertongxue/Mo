/** 图片挂入真实 DOM 前先用惰性模板检查来源，禁止 srcset 绕过用户选择。 */
let scope = ''
const allowed = new Set<string>()
export function resetImageAccess(key: string) {
  if (scope !== key) { allowed.clear(); scope = key }
}

export function mountMarkup(host: HTMLElement, html: string, exportOnly = false) {
  if (!/<(?:img|source|picture)\b/i.test(html) || !/(?:https?:|[\\/]{2}|srcset|&|<source|[\r\t]|\n\S+:)/i.test(html)) {
    host.innerHTML = html
    return
  }
  const template = document.createElement('template')
  template.innerHTML = html
  for (const source of template.content.querySelectorAll('source,[srcset]')) source.removeAttribute('srcset')
  for (const img of template.content.querySelectorAll<HTMLImageElement>('img[src]')) {
    const src = img.getAttribute('src')!.trim().replace(/[\t\r\n]/g, '')
    if (!/^(?:https?:|[\/\\]{2})/i.test(src)) continue
    let mode = 'ask'
    try { mode = localStorage.getItem('md-network-images') || 'ask' } catch { /* 默认逐次允许 */ }
    img.referrerPolicy = 'no-referrer'
    if (mode === 'always' || (mode === 'ask' && allowed.has(src))) continue
    const hint = document.createElement('button')
    hint.type = 'button'
    hint.className = 'network-image'
    hint.dataset.externalBlocked = '1'
    let label = '外部图片'
    try { label = new URL(src, document.baseURI).hostname } catch { /* 不展示签名参数 */ }
    hint.textContent = mode === 'never' ? '外部图片已停用 · ' + label : '本次加载图片 · ' + label
    hint.disabled = exportOnly || mode === 'never'
    const initial = scope
    hint.onmousedown = e => { e.stopPropagation(); e.preventDefault() }
    hint.onclick = e => {
      e.stopPropagation()
      if (scope !== initial || !hint.isConnected || hint.disabled) return
      try { if (localStorage.getItem('md-network-images') === 'never') return } catch { /* 本次允许 */ }
      allowed.add(src)
      img.addEventListener('error', () => {
        if (scope !== initial) return
        allowed.delete(src)
        hint.textContent = '加载失败，重试 · ' + label
        img.replaceWith(hint)
      }, {once:true})
      hint.replaceWith(img)
      img.src = src
    }
    img.removeAttribute('src')
    img.replaceWith(hint)
  }
  host.replaceChildren(template.content)
}
