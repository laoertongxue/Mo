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
  const label = '光标进入时显示 Markdown 标记（高级）'
  const reveal = switchEl(label, () => !!prefs.revealInlineMarks, v => {
    prefs.revealInlineMarks = v
    fold.disabled = !v
    h.onPrefsChange(prefs)
  })
  gEditor.appendChild(rowEl(label, hintEl('默认只显示文字样式。随时可用源码或分栏查看原文。'), reveal))
  const fold = switchEl(
    '行内标记在光标离开后收起',
    () => prefs.foldMarks !== false,
    (v) => {
      prefs.foldMarks = v
      h.onPrefsChange(prefs)
    },
  )
  gEditor.appendChild(
    rowEl('行内标记在光标离开后收起', hintEl('仅在显示标记时生效。关闭后，标记会保留到离开当前段落。'), fold),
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

  return { gEditor, spell, reveal, fold, brush, modeButtons, paintEditorModes }
}
