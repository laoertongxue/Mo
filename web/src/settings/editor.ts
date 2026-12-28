import type { SettingsPanelHandlers, SettingsPrefs } from './types'
import { group, hintEl, rowEl, switchEl } from './controls'
import { bindModeHint } from '../ui/mode-hints'

export function createEditorSettings(h: SettingsPanelHandlers, prefs: SettingsPrefs, markDirty: () => void) {
  // ---- 编辑器 ----
  const gEditor = group('编辑行为')
  const brush = switchEl('毛笔光标', () => prefs.brushCursor !== false, v => {
    prefs.brushCursor = v
    h.onPrefsChange(prefs)
  })
  gEditor.appendChild(rowEl('毛笔光标', hintEl('正文使用毛笔指针和细笔锋。关闭后恢复标准光标。'), brush))
  const spell = switchEl(
    '拼写检查',
    () => prefs.spellcheck,
    (v) => {
      prefs.spellcheck = v
      h.onPrefsChange(prefs)
    },
  )
  gEditor.appendChild(
    rowEl('拼写检查', hintEl('空闲时检查。自带一小份中文易错词；整篇中文还要系统词典。代码和公式不查。'), spell),
  )
  const fold = switchEl(
    '行内标记在光标离开后收起',
    () => prefs.foldMarks !== false,
    (v) => {
      prefs.foldMarks = v
      h.onPrefsChange(prefs)
    },
  )
  gEditor.appendChild(
    rowEl('行内标记在光标离开后收起', hintEl('开启时，光标离开加粗、链接等文字后隐藏 Markdown 标记。'), fold),
  )
  const modeRow = document.createElement('span')
  modeRow.className = 'writing-modes'
  const modeButtons: { id: 'focus' | 'typewriter' | 'zen'; el: HTMLButtonElement }[] = []
  for (const [id, label] of [
    ['focus', '专注'],
    ['typewriter', '打字机'],
    ['zen', '禅'],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    bindModeHint(b, id)
    b.onclick = () => {
      h.onEditorAction(id)
      markDirty()
      paintEditorModes()
    }
    modeRow.appendChild(b)
    modeButtons.push({ id, el: b })
  }
  function paintEditorModes(): void {
    const m = h.getEditorModes()
    for (const b of modeButtons) {
      const on = m[b.id]
      b.el.classList.toggle('on', on)
      b.el.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
  }
  gEditor.appendChild(rowEl('写作视图', hintEl('三种模式可同时开启。按 Esc 退出禅模式。'), modeRow))

  return { gEditor, spell, fold, brush, modeButtons, paintEditorModes }
}
