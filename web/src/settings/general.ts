import type { SettingsPanelHandlers, SettingsPrefs } from './types'
import { group, hintEl, rowEl, switchEl } from './controls'
import { addTag, removeTag } from '../tags'

export function createGeneral(h: SettingsPanelHandlers, prefs: SettingsPrefs, markDirty: () => void) {
  // ---- 通用 ----
  const gGeneral = group('启动与保存')
  const startupSel = document.createElement('select')
  for (const [value, label] of [
    ['last', '恢复上次打开的文件'],
    ['blank', '打开空白文档'],
  ] as const) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    startupSel.appendChild(o)
  }
  startupSel.onchange = () => {
    prefs.startup = startupSel.value as SettingsPrefs['startup']
    h.onPrefsChange(prefs)
  }
  gGeneral.appendChild(rowEl('墨启动时', hintEl('无外部打开请求时生效'), startupSel))
  const autosave = document.createElement('select')
  for (const secs of [0, 10, 30, 60]) {
    const o = document.createElement('option')
    o.value = String(secs)
    o.textContent = secs === 0 ? '关闭' : `${secs} 秒`
    autosave.appendChild(o)
  }
  gGeneral.appendChild(
    rowEl(
      '自动保存',
      hintEl('每 N 秒按周期自动保存；连续打字也会写入，不会一直等停笔。没有路径的新文档不会弹出另存为。'),
      autosave,
    ),
  )
  const recordRecent = switchEl(
    '记录最近打开的文件',
    () => prefs.recordRecent,
    (v) => {
      prefs.recordRecent = v
      syncRecentControls()
      markDirty()
    },
  )
  gGeneral.appendChild(rowEl('记录最近打开的文件', hintEl('同时记住阅读位置和光标。关闭后暂停记录和恢复，已有记录会保留。'), recordRecent))
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.className = 'settings-inline-action'
  clear.textContent = '清空最近记录'
  const hint = hintEl('')
  let pendingClear = false
  let recentCount = 0
  function syncRecentControls() {
    startupSel.disabled = !prefs.recordRecent
    startupSel.value = prefs.recordRecent ? prefs.startup : 'blank'
    clear.disabled = recentCount === 0
    clear.textContent = pendingClear ? '撤回清空' : '清空最近记录'
    hint.textContent = pendingClear
      ? '点击「完成」后清空，不删除文件、草稿和版本。'
      : '本机保留 ' + recentCount + ' 条记录。清空会移除路径和阅读位置，不删除文稿。'
  }
  clear.onclick = () => {
    pendingClear = !pendingClear
    syncRecentControls()
    markDirty()
  }
  gGeneral.appendChild(rowEl('历史记录', hint, clear))

  const gDocTags = group('添加标签')
  gDocTags.id = 'settings-doc-tags'
  const docTagsHint = document.createElement('p')
  docTagsHint.className = 'settings-hint-block'
  docTagsHint.textContent = '标签在点「完成」时写入当前文档开头（可撤销）；取消或关闭不会修改文件与标签。'
  gDocTags.appendChild(docTagsHint)
  const docTagsRow = document.createElement('div')
  docTagsRow.className = 'settings-doc-tags'
  gDocTags.appendChild(docTagsRow)
  const docTagsEmpty = document.createElement('p')
  docTagsEmpty.className = 'settings-hint-block'
  docTagsEmpty.textContent = '请先打开并保存一篇笔记，再添加标签。'
  gDocTags.appendChild(docTagsEmpty)

  type DocTagState = { path: string; title: string; tags: string[] }
  let docTagState: DocTagState | null = null
  let docTagDirty = false
  let docTagError = ''

  function paintDocTags(forceReload = false): void {
    if (forceReload || !docTagState) {
      const cur = h.onGetDocTags()
      docTagState = cur ? { path: cur.path, title: cur.title, tags: [...cur.tags] } : null
      docTagDirty = false
      docTagError = ''
    }
    const cur = docTagState
    docTagsRow.replaceChildren()
    if (!cur) {
      docTagsEmpty.hidden = false
      docTagsRow.hidden = true
      return
    }
    docTagsEmpty.hidden = true
    docTagsRow.hidden = false
    const title = document.createElement('div')
    title.className = 'settings-doc-tags-title'
    title.textContent = cur.title || '当前笔记'
    docTagsRow.appendChild(title)
    const chips = document.createElement('div')
    chips.className = 'settings-doc-tags-chips'
    for (const tag of cur.tags) {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'settings-tag-chip'
      chip.textContent = `#${tag}`
      chip.title = '移除标签'
      chip.onclick = () => {
        cur.tags = removeTag(cur.tags, tag)
        docTagDirty = true
        docTagError = ''
        markDirty()
        paintDocTags()
      }
      chips.appendChild(chip)
    }
    const input = document.createElement('input')
    input.className = 'settings-tag-input'
    input.placeholder = '输入标签后回车'
    input.setAttribute('aria-label', '添加标签')
    input.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229 || e.key !== 'Enter') return
      e.preventDefault()
      const res = addTag(cur.tags, input.value)
      if (res.error) {
        docTagError = res.error
        paintDocTags()
        requestAnimationFrame(() => docTagsRow.querySelector<HTMLInputElement>('.settings-tag-input')?.focus())
        return
      }
      if (res.tags.length !== cur.tags.length) {
        cur.tags = res.tags
        docTagDirty = true
        docTagError = ''
        markDirty()
      }
      input.value = ''
      paintDocTags()
      requestAnimationFrame(() => docTagsRow.querySelector<HTMLInputElement>('.settings-tag-input')?.focus())
    }
    chips.appendChild(input)
    docTagsRow.appendChild(chips)
    if (docTagError) {
      const err = document.createElement('p')
      err.className = 'settings-tag-error'
      err.setAttribute('role', 'alert')
      err.textContent = docTagError
      docTagsRow.appendChild(err)
    }
    const note = document.createElement('p')
    note.className = 'settings-note'
    note.textContent = '标签随 Markdown 文首 front matter 带走；星标只是本机笔记库的标记。'
    docTagsRow.appendChild(note)
  }

  return {
    gGeneral,
    syncRecentControls,
    loadRecent(count: number) {
      recentCount = count
      pendingClear = false
      syncRecentControls()
    },
    get clearRecent() { return pendingClear },
    gDocTags,
    autosave,
    recordRecent,
    startupSel,
    paintDocTags,
    get pendingTags() {
      return docTagState && docTagDirty ? { path: docTagState.path, tags: [...docTagState.tags] } : null
    },
    refreshDocTags() {
      if (!docTagDirty) paintDocTags(true)
    },
  }
}
