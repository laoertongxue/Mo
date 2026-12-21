import type { SettingsPanelHandlers, SettingsPrefs } from './types'
import { group, hintEl, rowEl, switchEl } from './controls'

export function createEditorSettings(h: SettingsPanelHandlers, prefs: SettingsPrefs, markDirty: () => void) {
  // ---- 编辑器 ----
  const gEditor = group('编辑行为')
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
  gEditor.appendChild(rowEl('写作视图', hintEl('状态栏右侧常驻；禅会收起书架、顶栏、大纲与状态栏。'), modeRow))

  return { gEditor, spell, fold, modeButtons, paintEditorModes }
}
