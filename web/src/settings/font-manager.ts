import type { ReadingView, SettingsPrefs } from './types'
import { MO_MOTTO } from '../app/brand'
import {
  bodyFontCss, DEFAULT_BODY_FONT, fontLabel, fontStack, localFontFamilies, matchingFonts,
  suggestedFonts, syncFontChoices, type FontFamily,
} from './fonts'

export function createFontManager(
  prefs: SettingsPrefs,
  chooseDocument: (stack: string) => void,
  changeDefaults: () => void,
  markDirty: () => void,
) {
  const globalFace = document.createElement('select')
  globalFace.setAttribute('aria-label', '全局默认字体')
  const face = document.createElement('select')
  face.setAttribute('aria-label', '当前文稿字体')
  const fields = document.createElement('div')
  fields.className = 'font-fields'
  function field(text: string, select: HTMLSelectElement) {
    const label = document.createElement('label')
    label.append(text, select)
    fields.append(label)
  }
  field('全局默认', globalFace)
  field('当前文稿', face)
  const preview = document.createElement('div')
  preview.className = 'font-sample'
  const sample = document.createElement('span')
  sample.textContent = MO_MOTTO
  const mixed = document.createElement('span')
  mixed.className = 'font-mixed'
  const code = document.createElement('code')
  code.textContent = 'note.md'
  mixed.append('沿河散步，写完第3章。Mo 0123　', code)
  const caption = document.createElement('small')
  preview.append(sample, caption, mixed)
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'font-manage'
  toggle.textContent = '字体管理'
  toggle.setAttribute('aria-label', '字体管理')
  const panel = document.createElement('div')
  panel.id = 'font-manager'
  toggle.setAttribute('aria-controls', panel.id)
  const targets = document.createElement('div')
  targets.className = 'font-targets'
  targets.setAttribute('role', 'group')
  targets.setAttribute('aria-label', '字体应用范围')
  const globalTarget = document.createElement('button')
  const docTarget = document.createElement('button')
  globalTarget.type = docTarget.type = 'button'
  globalTarget.textContent = '全局默认'
  docTarget.textContent = '当前文稿'
  targets.append(globalTarget, docTarget)
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = '搜索本机字体'
  search.setAttribute('aria-label', search.placeholder)
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'font-manage'
  refresh.textContent = '刷新'
  const results = document.createElement('div')
  results.className = 'font-results'
  const status = document.createElement('span')
  status.className = 'settings-note'
  status.setAttribute('role', 'status')
  panel.append(targets, search, refresh, results, status)

  let fonts: FontFamily[] = []
  let request = 0
  let reading: ReadingView
  let global = false
  const defaultFont = () => prefs.defaultFont || DEFAULT_BODY_FONT
  const selected = () => global ? defaultFont() : reading.fontFamily
  const pinned = () => prefs.favoriteFonts ?? suggestedFonts
  function choose(stack: string) {
    if (global) {
      prefs.defaultFont = stack
      changeDefaults()
    } else {
      if (face.disabled) return
      chooseDocument(stack)
      reading = { ...reading, fontFamily: stack }
    }
    paint(reading)
    markDirty()
  }
  globalFace.onchange = () => { global = true; choose(globalFace.value) }
  face.onchange = () => { global = false; choose(face.value) }
  globalTarget.onclick = () => { global = true; paint(reading) }
  docTarget.onclick = () => { global = false; paint(reading) }
  function paint(r: ReadingView, hasDocument = !face.disabled) {
    reading = r
    face.disabled = docTarget.disabled = !hasDocument
    if (!hasDocument) global = true
    const base = defaultFont()
    syncFontChoices(globalFace, base, pinned(), null)
    syncFontChoices(face, r.fontFamily, pinned(), base)
    if (!hasDocument) face.replaceChildren(new Option('请先打开文稿', ''))
    globalTarget.setAttribute('aria-pressed', String(global))
    docTarget.setAttribute('aria-pressed', String(!global))
    preview.style.fontSize = r.fontSize + 'px'
    preview.style.lineHeight = String(r.lineHeight)
    showSample()
    for (const button of results.querySelectorAll<HTMLButtonElement>('[data-font]')) {
      button.setAttribute('aria-pressed', String(fontStack(button.dataset.font!) === selected()))
    }
  }

  // 悬停和键盘浏览仅试排样张，不触发正文重排或写入偏好。
  function showSample(candidate?: FontFamily) {
    if (!reading) return
    const family = bodyFontCss(candidate ? fontStack(candidate[0]) : selected(), defaultFont())
    sample.style.fontFamily = mixed.style.fontFamily = family
    caption.textContent = candidate ? '试看 · ' + candidate[1] :
      global && reading.fontFamily ? '全局预览 · 本篇仍使用' + fontLabel(reading.fontFamily) :
      reading.fontFamily ? '仅此文稿' : !face.disabled ? '跟随全局' : '全局预览'
    caption.title = caption.textContent
  }

  function render() {
    showSample()
    const matches = matchingFonts(fonts, search.value, pinned())
    results.replaceChildren()
    results.scrollTop = 0
    status.textContent = matches.length ? `${matches.length} 款字体 · 点星标加入常用` : '没有匹配的字体，安装后可刷新'
    const append = (from: number) => {
      for (const [name, label] of matches.slice(from, from + 24)) {
        const row = document.createElement('div')
        const use = document.createElement('button')
        use.type = 'button'
        use.dataset.font = name
        use.textContent = label
        if (label !== name && !label.includes(name)) {
          const secondary = document.createElement('small')
          secondary.textContent = name
          use.append(secondary)
        }
        use.setAttribute('aria-pressed', String(selected() === fontStack(name)))
        use.onmouseenter = use.onfocus = () => showSample([name, label])
        use.onmouseleave = use.onblur = () => showSample()
        use.onclick = () => choose(fontStack(name))
        const star = document.createElement('button')
        star.type = 'button'
        star.className = 'font-pin'
        const paintStar = () => {
          const on = pinned().includes(name)
          star.textContent = on ? '★' : '☆'
          star.title = (on ? '从常用移除' : '加入常用') + ' · ' + label
          star.setAttribute('aria-label', star.title)
          star.setAttribute('aria-pressed', String(on))
        }
        paintStar()
        star.onclick = () => {
          const all = pinned()
          prefs.favoriteFonts = all.includes(name) ? all.filter(s => s !== name) : [...all, name]
          paintStar()
          paint(reading)
          markDirty()
        }
        row.append(use, star)
        results.append(row)
      }
      if (from + 24 < matches.length) {
        const more = document.createElement('button')
        more.type = 'button'
        more.className = 'font-manage'
        more.textContent = '显示更多字体'
        more.onclick = () => {
          const last = more.previousElementSibling
          more.remove()
          append(from + 24)
          last?.nextElementSibling?.querySelector('button')?.focus()
        }
        results.append(more)
      }
    }
    append(0)
  }

  async function load() {
    const id = ++request
    fonts = []
    status.textContent = '正在读取本机字体…'
    results.replaceChildren()
    try {
      const list = await localFontFamilies()
      if (id !== request) return
      fonts = list
      paint(reading)
      render()
      const group = panel.closest('.settings-group')
      const pane = panel.closest('.settings-content')
      if (group && pane && group.clientHeight + 18 <= pane.clientHeight) {
        group.scrollIntoView({ block: 'start' })
      } else if (pane && panel.clientHeight + preview.clientHeight + 32 <= pane.clientHeight) {
        preview.scrollIntoView({ block: 'start' })
      } else {
        panel.scrollIntoView({ block: 'center' })
      }
    } catch {
      if (id === request) status.textContent = '无法读取本机字体，请刷新重试'
    }
  }
  function close(keepScope = false) {
    ++request
    if (!keepScope) global = false
    showSample()
    toggle.setAttribute('aria-expanded', 'false')
    panel.hidden = true
    search.value = ''
    results.replaceChildren()
    fonts = []
  }
  close()
  toggle.onclick = () => {
    if (!panel.hidden) return close(true)
    toggle.setAttribute('aria-expanded', 'true')
    panel.hidden = false
    search.focus()
    void load()
  }
  refresh.onclick = () => void load()
  search.oninput = e => { e.stopPropagation(); render() }
  search.onchange = e => e.stopPropagation()
  panel.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return
    const row = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-font]')
    if (row && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const prev = e.key === 'ArrowUp'
      const next = prev ? row.parentElement?.previousElementSibling : row.parentElement?.nextElementSibling
      if (!next && prev) search.focus()
      else if (next instanceof HTMLButtonElement) next.focus()
      else next?.querySelector<HTMLButtonElement>('[data-font]')?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
      toggle.focus()
    } else if (e.target === search && (e.key === 'Enter' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const first = results.querySelector<HTMLButtonElement>('[data-font]')
      if (e.key === 'Enter') first?.click()
      else first?.focus()
    }
  }
  return { fields, face, globalFace, toggle, preview, panel, paint, close }
}
