import type { SettingsPanelHandlers, SettingsPrefs } from './types'
import { columnWidths, dailyReading, matchesPreset, readingPresets, withPreset } from './typography'
import { group, hintEl, rowEl, switchEl, syncReadingSelect } from './controls'
import { papers } from './paper'
import { createFontManager } from './font-manager'

export function createAppearance(h: SettingsPanelHandlers, prefs: SettingsPrefs, markDirty: () => void) {
  const gPaper = group('界面配色')
  const options = document.createElement('div')
  options.className = 'paper-options'
  options.setAttribute('role', 'group')
  options.setAttribute('aria-label', '界面配色')
  function paintPaper() {
    for (const button of options.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.paper === (prefs.paper ?? 'system')))
    }
  }
  for (const [id, title] of papers) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.paper = id
    button.textContent = title
    button.onclick = () => {
      if (prefs.paper === id) return
      prefs.paper = id
      paintPaper()
      h.onPrefsChange(prefs)
      markDirty()
    }
    options.append(button)
  }
  const choice = rowEl('写作外观', hintEl('跟随系统切换浅色与深色。打印与导出保留白底。'), options)
  choice.classList.add('paper-choice')
  gPaper.append(choice)
  const gAppearance = group('阅读排版')
  const readBox = document.createElement('div')
  readBox.id = 'reading-in-appearance'
  const readNote = document.createElement('span')
  readNote.textContent = '仅此文稿'
  const styles = document.createElement('div')
  styles.className = 'reading-presets'
  styles.setAttribute('role', 'group')
  styles.setAttribute('aria-label', '当前文稿排版预设')
  const presetButtons = readingPresets.map(preset => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = preset.label
    b.title = `${preset.fontSize}px · 行距 ${preset.lineHeight} · 段距 ${preset.paraGap}px · 版心 ${preset.colWidth}px`
    b.onclick = () => {
      const view = h.onGetReading()
      if (matchesPreset(view, preset)) return
      h.onSetReading(withPreset(view, preset))
      markDirty()
      paintReading()
    }
    styles.append(b)
    return b
  })
  const measure = document.createElement('span')
  measure.className = 'reading-measure'
  styles.prepend(readNote)
  styles.append(measure)
  const fontSeg = document.createElement('div')
  fontSeg.className = 'reading-font-seg'
  fontSeg.setAttribute('role', 'group')
  fontSeg.setAttribute('aria-label', '正文字号')
  const fontButtons: { value: number; el: HTMLButtonElement }[] = []
  for (const [value, label] of [
    [15, '小'],
    [dailyReading.fontSize, '标准'],
    [18, '大'],
    [20, '特大'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.setAttribute('aria-pressed', 'false')
    b.onclick = () => {
      h.onSetReading({ ...h.onGetReading(), fontSize: value })
      markDirty()
      paintReading()
    }
    fontSeg.appendChild(b)
    fontButtons.push({ value, el: b })
  }
  const widthSel = document.createElement('select')
  widthSel.setAttribute('aria-label', '版心宽度')
  for (const w of columnWidths) {
    const o = document.createElement('option')
    o.value = String(w)
    o.textContent = `版心 ${w}`
    widthSel.appendChild(o)
  }
  widthSel.onchange = () => {
    h.onSetReading({ ...h.onGetReading(), colWidth: Number(widthSel.value) })
    paintReading()
  }
  const fonts = createFontManager(prefs,
    fontFamily => h.onSetReading({ ...h.onGetReading(), fontFamily }),
    () => h.onPrefsChange(prefs),
    markDirty,
  )
  const lhSel = document.createElement('select')
  lhSel.setAttribute('aria-label', '行距')
  for (const n of [1.4, 1.6, dailyReading.lineHeight, 1.8, 1.9, 2, 2.2]) {
    const o = document.createElement('option')
    o.value = String(n)
    o.textContent = `行距 ${n}`
    lhSel.appendChild(o)
  }
  lhSel.onchange = () => {
    h.onSetReading({ ...h.onGetReading(), lineHeight: Number(lhSel.value) })
    paintReading()
  }
  const gapSel = document.createElement('select')
  gapSel.setAttribute('aria-label', '段间距')
  for (const n of [0, 8, 12, 16, 18, 20, 24, 32]) {
    const o = document.createElement('option')
    o.value = String(n)
    o.textContent = `段距 ${n}`
    gapSel.appendChild(o)
  }
  gapSel.onchange = () => {
    h.onSetReading({ ...h.onGetReading(), paraGap: Number(gapSel.value) })
    paintReading()
  }
  function paintReading(): void {
    const r = h.onGetReading()
    for (const b of fontButtons) {
      const on = b.value === r.fontSize
      b.el.classList.toggle('on', on)
      b.el.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    syncReadingSelect(widthSel, String(r.colWidth), `当前 ${r.colWidth}px`)
    const hasDocument = h.hasDocument?.() ?? true
    fonts.paint(r, hasDocument)
    for (const [i, button] of presetButtons.entries()) {
      button.disabled = !hasDocument
      button.setAttribute('aria-pressed', String(hasDocument && matchesPreset(r, readingPresets[i])))
    }
    measure.textContent = hasDocument ? `满行约 ${Math.floor(r.colWidth / r.fontSize)} 字` : '打开文稿后可调整'
    measure.title = '按版心宽度和字号估算全角字数，实际随窗口和字体变化'
    for (const control of [widthSel, lhSel, gapSel, ...fontButtons.map(b => b.el)]) control.disabled = !hasDocument
    const lh = Number.isFinite(r.lineHeight) ? r.lineHeight : dailyReading.lineHeight
    syncReadingSelect(lhSel, String(lh), `当前行距 ${lh}`)
    const gap = Number.isFinite(r.paraGap) ? r.paraGap : dailyReading.paraGap
    syncReadingSelect(gapSel, String(gap), `当前段距 ${gap}`)
  }
  const controls = document.createElement('div')
  controls.className = 'reading-controls'
  controls.append(fontSeg, lhSel, gapSel, widthSel)
  readBox.append(fonts.fields, fonts.toggle, fonts.preview, fonts.panel, styles, controls)
  gAppearance.appendChild(readBox)

  // ---- 外观 / 工作区 ----
  const gWorkspace = group('窗口布局')
  const sidebarSwitch = switchEl(
    '显示书架',
    () => prefs.showSidebar,
    (v) => {
      prefs.showSidebar = v
      h.onPrefsChange(prefs)
    },
  )
  gWorkspace.appendChild(
    rowEl(
      '显示书架',
      hintEl('收起左栏以扩大写作区域，随时可从顶部重新打开。'),
      sidebarSwitch,
    ),
  )
  const outlineSwitch = switchEl('显示大纲', () => prefs.showOutline, (v) => {
    prefs.showOutline = v
    h.onPrefsChange(prefs)
  })
  gWorkspace.append(rowEl('显示大纲', hintEl('窄窗口中改用快速跳转。'), outlineSwitch))
  const statusbarSwitch = switchEl(
    '显示状态栏',
    () => prefs.showStatusbar,
    (v) => {
      prefs.showStatusbar = v
      h.onPrefsChange(prefs)
    },
  )
  gWorkspace.appendChild(rowEl('显示状态栏', hintEl('底部字数与模式'), statusbarSwitch))

  return { gPaper, paintPaper, gAppearance, gWorkspace, sidebarSwitch, outlineSwitch, statusbarSwitch, paintReading, fonts }
}
