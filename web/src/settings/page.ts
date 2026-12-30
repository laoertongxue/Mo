import { dailyReading, defaultMeasure } from './typography'
import { createFileSettings } from './files'
import { createImageSettings } from './images'
import type { SettingsPanelHandlers, SettingsPrefs, Settings, ReadingView } from './types'
import { modalStack } from '../ui/modal'
import { rememberedPage, savePage } from '../page-setup'
import { askInApp } from '../ui/dialogs'
import { hintEl, rowEl, paintSwitch, syncReadingSelect } from './controls'
import { createAppearance } from './appearance'
import { DEFAULT_BODY_FONT, suggestedFonts } from './fonts'
import { inkMark } from '../app/brand'
import { createEditorSettings } from './editor'
import { createGeneral } from './general'
import { createExportSettings } from './export'

/** 设置弹窗。保留自绘的二次确认框在其上层。 */
export function createSettingsPage(h: SettingsPanelHandlers) {
  const el = document.createElement('div')
  el.id = 'settings-page'
  el.className = 'settings-page'
  el.hidden = true
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  el.setAttribute('aria-labelledby', 'settings-title')
  const backdrop = document.createElement('div')
  backdrop.className = 'settings-backdrop'
  backdrop.setAttribute('aria-hidden', 'true')
  backdrop.onmousedown = e => e.preventDefault()
  backdrop.onclick = async () => {
    if (el.hidden || el.inert || modalStack.length) return
    const snap = openedSnap
    if (settingsDirty && !(await askInApp('放弃未保存的设置并关闭？', '放弃修改'))) return
    if (!el.hidden && snap === openedSnap) abandon()
  }
  let settingsReturnFocus: HTMLElement | null = null
  const setPageInert = (on: boolean): void => {
    const app = document.getElementById('app') as (HTMLElement & { inert?: boolean }) | null
    if (on) el.before(backdrop)
    else backdrop.remove()
    if (app) app.inert = on
  }
  el.addEventListener('keydown', (e) => {
    if (el.hidden || e.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && !modalStack.length) {
      e.preventDefault()
      e.stopPropagation()
      if (!results.hidden) {
        setCategory(activeCategory)
        search.focus()
        return
      }
      abandon()
      return
    }
    if (e.key !== 'Tab') return
    // 上面还开着自绘弹层时让弹层自己圈焦点，否则键盘到不了弹层按钮。
    if (modalStack.length) return
    const focusables = [
      ...el.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((n) => n.offsetParent !== null)
    if (!focusables.length) return
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement
    if (e.shiftKey && (active === first || !el.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !el.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  })

  const head = document.createElement('div')
  head.className = 'settings-page-head'
  const headText = document.createElement('div')
  const title = document.createElement('h1')
  title.id = 'settings-title'
  title.textContent = '应用设置'
  const mark = inkMark()
  mark.setAttribute('aria-hidden', 'true')
  title.prepend(mark)
  headText.appendChild(title)
  const closeBtn = document.createElement('button')
  closeBtn.className = 'settings-page-close'
  closeBtn.type = 'button'
  closeBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
  closeBtn.title = '放弃本次修改并关闭 (Esc)'
  closeBtn.setAttribute('aria-label', '关闭设置（不保存）')
  closeBtn.onclick = () => abandon()
  head.appendChild(headText)
  const search = document.createElement('input')
  search.type = 'search'
  search.className = 'settings-search'
  search.placeholder = '搜索设置'
  search.setAttribute('aria-label', '搜索设置')
  const searchBox = document.createElement('label')
  searchBox.className = 'settings-search-box'
  searchBox.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.7"/><path d="m13 13 4.5 4.5" stroke-linecap="round"/></svg>'
  searchBox.append(search)
  head.appendChild(searchBox)
  head.appendChild(closeBtn)

  const shell = document.createElement('div')
  shell.className = 'settings-shell'
  const nav = document.createElement('aside')
  nav.className = 'settings-nav'
  nav.setAttribute('aria-label', '设置分区')
  const body = document.createElement('main')
  body.className = 'settings-content'
  shell.appendChild(nav)
  shell.appendChild(body)
  el.appendChild(head)
  el.appendChild(shell)

  const prefs: SettingsPrefs = { ...h.getPrefs() }
  const general = createGeneral(h, prefs, markDirty)
  const { gGeneral, gDocTags, autosave, recordRecent, paintDocTags } = general
  const { gPaper, paintPaper, gAppearance, gWorkspace, sidebarSwitch, outlineSwitch, statusbarSwitch, paintReading, fonts } = createAppearance(h, prefs, markDirty)
  const { gEditor, spell, reveal, fold, brush, modeButtons, paintEditorModes } = createEditorSettings(h, prefs, markDirty)
  const { gExport, gPage, exportSel, paperSel, marginSel } = createExportSettings()

  const images = createImageSettings(h, prefs)
  const { gImages, gS3 } = images
  const files = createFileSettings(h, markDirty)
  const { gVault, syncDetails, gHistory, historyLimit, historyDays } = files

  // ---- 分区导航（对齐 Inkora：通用 / 外观 / 编辑器 / 图像 / 文件 / 导出）----
  const categories: { id: string; label: string; hint: string; items: HTMLElement[] }[] = [
    { id: 'general', label: '通用', hint: '启动、自动保存、标签', items: [gGeneral, gDocTags] },
    { id: 'appearance', label: '外观', hint: '配色、字体、版心', items: [gPaper, gAppearance, gWorkspace] },
    { id: 'editor', label: '编辑器', hint: '拼写、标记、写作视图', items: [gEditor] },
    { id: 'images', label: '图像', hint: '本地图片、云端图床', items: [gImages, gS3] },
    { id: 'files', label: '文件', hint: '笔记库、同步、版本', items: [gVault, syncDetails, gHistory] },
    { id: 'export', label: '导出', hint: '默认格式、打印与 PDF', items: [gExport, gPage] },
  ]
  const categoriesEl: HTMLElement[] = []
  const navButtons: HTMLButtonElement[] = []
  let activeCategory = 'general'
  const categoryAlias: Record<string, string> = {
    tags: 'general',
    sync: 'files',
    history: 'files',
    // 旧「文件与图片」拆成图像 / 文件；深链到图像更贴近图床配置
    images: 'images',
  }

  for (const cat of categories) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'settings-nav-item'
    btn.dataset.category = cat.id
    const label = document.createElement('span')
    label.className = 'settings-nav-label'
    label.textContent = cat.label
    const hint = document.createElement('span')
    hint.className = 'settings-nav-hint'
    hint.textContent = cat.hint
    btn.appendChild(label)
    btn.appendChild(hint)
    btn.onclick = () => setCategory(cat.id)
    btn.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return
      const index = navButtons.indexOf(btn)
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? categories.length - 1 :
        e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? index - 1 :
        e.key === 'ArrowDown' || e.key === 'ArrowRight' ? index + 1 : null
      if (to === null) return
      e.preventDefault()
      const next = navButtons[(to + categories.length) % categories.length]
      setCategory(next.dataset.category!)
      next.focus()
    }
    nav.appendChild(btn)
    navButtons.push(btn)

    const section = document.createElement('section')
    section.className = 'settings-category'
    section.dataset.category = cat.id
    const catHead = document.createElement('div')
    catHead.className = 'settings-category-head'
    const h2 = document.createElement('h2')
    h2.textContent = cat.label
    catHead.appendChild(h2)
    section.appendChild(catHead)
    for (const item of cat.items) section.appendChild(item)
    if (cat.id === 'files') {
      const openTrash = document.createElement('button')
      openTrash.type = 'button'
      openTrash.className = 'settings-reset'
      openTrash.textContent = '打开回收站…'
      openTrash.onclick = () => {
        // 走 abandon：释放 #app.inert、归还焦点，并丢弃未保存的设置修改。
        abandon()
        h.onOpenTrash()
      }
      section.appendChild(rowEl('回收站', hintEl('恢复或彻底删除移入回收站的文件和草稿'), openTrash))
    }
    body.appendChild(section)
    categoriesEl.push(section)
  }

  // 只索引说明与控件标签，避免把文件路径、密钥或文档标签带入搜索。
  const results = document.createElement('div')
  results.className = 'settings-results'
  results.hidden = true
  body.prepend(results)
  const entries = categoriesEl.flatMap((section, i) => {
    const cat = categories[i]
    const targets = section.querySelectorAll<HTMLElement>(
      '.settings-row, .settings-field, #reading-in-appearance > [aria-label], .reading-controls > [aria-label], .font-fields select, .settings-test',
    )
    const nodes = [...targets]
    if (section.contains(gDocTags)) nodes.push(gDocTags)
    return nodes.map((node) => {
      const group = node.closest('.settings-group')
      const heading = group?.querySelector('.settings-group-label')?.textContent ?? ''
      const name = node.getAttribute('aria-label') ??
        node.querySelector('[id^="settings-row-label-"], label > span, .settings-group-label')?.textContent ??
        node.textContent ?? ''
      const aliases = node === fonts.globalFace ? '正文字体 全局字体 默认字体 鸿蒙黑体' :
        node === fonts.face ? '正文字体 跟随全局 单篇文稿' :
        node === fonts.toggle ? '管理字体 字体收藏 鸿蒙黑体 HarmonyOS Sans SC 小米 MiSans' :
        group === syncDetails ? '同步 S3' :
        group === gS3 ? '图片 图床 S3 对象存储' : name === '版心宽度' ? '栏宽' : ''
      const fieldAlias = name.includes('存储桶') ? 'bucket' : name.includes('服务地址') ? 'endpoint' :
        name.includes('区域') ? 'region' : ''
      const keywords = [cat.label, heading, name, aliases, fieldAlias, node.querySelector('.hint')?.textContent,
        ...Array.from(node.querySelectorAll('option, .writing-modes button, .paper-options button'), (b) => b.textContent),
      ].join(' ').toLowerCase()
      return { cat, node, name, keywords }
    })
  })

  search.oninput = () => {
    const query = search.value.trim().toLowerCase()
    if (!query) return setCategory(activeCategory)
    const terms = query.split(/\s+/)
    const matches = entries.filter(({ keywords }) => terms.every((term) => keywords.includes(term)))
    matches.sort((a, b) => Number(b.name.toLowerCase().includes(query)) - Number(a.name.toLowerCase().includes(query)))
    for (const section of categoriesEl) section.hidden = true
    for (const btn of navButtons) {
      btn.classList.remove('active')
      btn.setAttribute('aria-current', 'false')
    }
    results.hidden = false
    const summary = document.createElement('div')
    summary.className = 'settings-group-label'
    summary.setAttribute('role', 'status')
    summary.textContent = matches.length ? `找到 ${matches.length} 项设置` : '没有匹配的设置，请换个关键词'
    results.replaceChildren(summary)
    for (const { cat, node, name } of matches) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'settings-result'
      const gated = syncDetails.contains(node) && !!node.closest('.settings-sync [hidden]')
      button.textContent = cat.label + ' · ' + name + (gated ? '（需先启用同步）' : '')
      button.onclick = () => {
        setCategory(cat.id)
        const target = gated ? syncDetails : node
        const details = target.closest('details')
        if (details) details.open = true
        const control = target.matches('select, button') ? target :
          target.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)')
        if (!control) target.tabIndex = -1
        const focusTarget = control ?? target
        focusTarget.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'center' })
      }
      results.appendChild(button)
    }
    body.scrollTop = 0
  }
  results.onkeydown = (e) => {
    if (e.isComposing || !(e.target instanceof HTMLButtonElement)) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling
    if (next instanceof HTMLButtonElement) next.focus()
    else if (e.key === 'ArrowUp') search.focus()
  }
  search.onkeydown = (e) => {
    if (e.isComposing || results.hidden) return
    const first = results.querySelector('button')
    if (e.key === 'Enter' || e.key === 'ArrowDown') e.preventDefault()
    if (e.key === 'Enter') first?.click()
    if (e.key === 'ArrowDown') first?.focus()
  }

  function focusCategory(id?: string) {
    if (id === 'tags' && activeCategory === 'general') {
      const field = gDocTags.querySelector<HTMLInputElement>('.settings-tag-input')
      gDocTags.scrollIntoView({ block: 'nearest' })
      if (field) return field.focus()
      gDocTags.tabIndex = -1
      return gDocTags.focus()
    }
    navButtons.find(b => b.dataset.category === activeCategory)?.focus({ preventScroll: true })
  }

  function setCategory(id: string): void {
    search.value = ''
    results.hidden = true
    results.replaceChildren()
    const resolved = categoryAlias[id] ?? id
    activeCategory = categories.some((c) => c.id === resolved) ? resolved : 'general'
    for (const b of navButtons) {
      const on = b.dataset.category === activeCategory
      b.classList.toggle('active', on)
      b.setAttribute('aria-current', on ? 'page' : 'false')
    }
    for (const section of categoriesEl) {
      section.hidden = section.dataset.category !== activeCategory
    }
    body.scrollTop = 0
  }

  // ---- 底部 ----
  const foot = document.createElement('div')
  foot.className = 'settings-page-foot'
  const note = document.createElement('span')
  note.className = 'settings-page-note'
  note.setAttribute('role', 'status')
  const actions = document.createElement('div')
  actions.className = 'settings-actions'
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.className = 'settings-reset'
  resetBtn.textContent = '重置应用设置'
  resetBtn.id = 'settings-reset'
  resetBtn.onclick = () => {
    void askInApp('把应用设置恢复为默认值？阅读排版不会被重置。点完成才会写入。', '恢复默认').then((ok) => {
      if (!ok) return
      resetApp()
      markDirty()
    })
  }
  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'settings-save'
  saveBtn.textContent = '完成'
  saveBtn.onclick = () => finish()
  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'settings-reset'
  cancelBtn.textContent = '取消'
  cancelBtn.onclick = () => abandon()
  foot.appendChild(resetBtn)
  actions.appendChild(cancelBtn)
  actions.appendChild(saveBtn)
  foot.appendChild(note)
  foot.appendChild(actions)
  el.appendChild(foot)

  let defaultFontSize: number = dailyReading.fontSize
  let settingsDirty = false
  let openedSnap: {
    settings: Settings
    prefs: SettingsPrefs
    reading: ReadingView
    modes: ReturnType<typeof h.getEditorModes>
  } | null = null

  function updateDirty(): void {
    note.textContent = settingsDirty ? '有未保存的修改' : ''
    note.classList.toggle('has-unsaved', settingsDirty)
    saveBtn.classList.toggle('has-unsaved', settingsDirty)
  }

  function markDirty(): void {
    if (settingsDirty) return
    settingsDirty = true
    updateDirty()
  }

  body.addEventListener('input', markDirty)
  body.addEventListener('change', markDirty)
  el.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('.switch')) markDirty()
  })

  function paintPrefs(): void {
    paintPaper()
    paintSwitch(outlineSwitch, prefs.showOutline)
    paintSwitch(sidebarSwitch, prefs.showSidebar)
    paintSwitch(statusbarSwitch, prefs.showStatusbar)
    paintSwitch(spell, prefs.spellcheck)
    paintSwitch(reveal, !!prefs.revealInlineMarks)
    fold.disabled = !prefs.revealInlineMarks
    paintSwitch(fold, prefs.foldMarks !== false)
    paintSwitch(brush, prefs.brushCursor !== false)
    paintSwitch(recordRecent, prefs.recordRecent)
    general.syncRecentControls()
  }

  function resetApp(): void {
    Object.assign(prefs, {
      favoriteFonts: [...suggestedFonts],
      defaultFont: DEFAULT_BODY_FONT,
      paper: 'system',
      mode: 'minimal',
      colWidth: defaultMeasure,
      spellcheck: false,
      autoUpload: false,
      networkImages: 'ask',
      showOutline: false,
      showSidebar: !!files.notesRoot,
      sidebarTab: 'files',
      sidebarWidth: 280,
      exportFormat: 'html',
      startup: 'last',
      recordRecent: true,
      showStatusbar: true,
      foldMarks: true,
      revealInlineMarks: false,
      brushCursor: true,
    } satisfies SettingsPrefs)
    fonts.close()
    paintReading()
    syncReadingSelect(autosave, '0', '关闭')
    exportSel.value = 'html'
    paperSel.value = 'A4'
    marginSel.value = '16mm'
    syncReadingSelect(historyLimit, '100', '100 版')
    syncReadingSelect(historyDays, '0', '永久')
    images.load({})
    files.resetSync()
    paintPrefs()
    h.onPrefsChange(prefs)
  }

  function collect(): Settings {
    return {
      font_size: defaultFontSize,
      image_folder: images.folder,
      autosave_secs: Number(autosave.value) || 0,
      history_limit: Number(historyLimit.value) || 100,
      history_days: Number(historyDays.value) || 0,
      s3: images.readS3(),
      sync: files.readSync(),
      recent: [],
      recent_hidden: !prefs.recordRecent,
      notes_root: files.notesRoot,
    }
  }

  async function finish(): Promise<void> {
    if (el.hidden || el.inert) return
    const snap = openedSnap
    el.inert = true
    try {
      await h.onSave(collect(), general.pendingTags)
    } finally {
      // 写入失败时页面仍打开，保留草稿和未保存提示，允许重试。
      if (snap === openedSnap && !el.hidden) {
        el.inert = false
        saveBtn.focus({ preventScroll: true })
      }
    }
  }

  function abandon(): void {
    if (el.inert || el.hidden) return
    fonts.close()
    const snap = openedSnap
    el.hidden = true
    setPageInert(false)
    if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus({ preventScroll: true })
    if (snap) {
      const now = h.getEditorModes()
      for (const { id } of modeButtons) {
        if (now[id] !== snap.modes[id]) h.onEditorAction(id)
      }
      h.onAbandon(snap.settings, snap.prefs, snap.reading)
    }
  }

  return {
    el,
    show(s: Settings, category?: string): void {
      if (!el.hidden) {
        if (category) {
          setCategory(category)
          focusCategory(category)
        }
        return
      }
      openedSnap = {
        modes: { ...h.getEditorModes() },
        settings: JSON.parse(JSON.stringify(s)) as Settings,
        prefs: JSON.parse(JSON.stringify(h.getPrefs())) as SettingsPrefs,
        reading: JSON.parse(JSON.stringify(h.onGetReading())) as ReadingView,
      }
      if (category) activeCategory = category
      defaultFontSize = s.font_size > 0 ? s.font_size : dailyReading.fontSize
      Object.assign(prefs, h.getPrefs())
      general.loadRecent(s.recent?.length ?? 0)
      exportSel.value = prefs.exportFormat
      const page = rememberedPage()
      paperSel.value = page.paper
      marginSel.value = page.margin
      // 手改 settings.json 的非预设值要能原样回显，否则下拉落到首项、点完成就静默改掉。
      const secs = s.autosave_secs ?? 0
      syncReadingSelect(autosave, String(secs), secs === 0 ? '关闭' : `当前 ${secs} 秒`)
      const limit = s.history_limit || 100
      syncReadingSelect(historyLimit, String(limit), `当前 ${limit} 版`)
      const days = s.history_days ?? 0
      syncReadingSelect(historyDays, String(days), days === 0 ? '永久' : `当前 ${days} 天`)
      paintReading()
      images.load(s)
      files.load(s)
      paintPrefs()
      paintDocTags(true)
      paintEditorModes()
      setCategory(activeCategory)
      settingsDirty = false
      updateDirty()
      settingsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setPageInert(true)
      el.hidden = false
      // WebKit 在隐藏的滚动容器上忽略 scrollTop，不能沿用上一次的滚动位置。
      body.scrollTop = 0
      // 不依赖绘制帧交接焦点，也不抢走用户刚进入的输入框。
      queueMicrotask(() => {
        if (!el.hidden && !el.contains(document.activeElement)) focusCategory(category)
      })
    },
    get clearRecent() { return general.clearRecent },
    commitExportPreferences(): void {
      if (files.notesRoot && files.notesRoot !== openedSnap?.settings.notes_root && prefs.showSidebar === openedSnap?.prefs.showSidebar) {
        prefs.showSidebar = true
        prefs.sidebarTab = 'files'
      }
      prefs.exportFormat = exportSel.value as SettingsPrefs['exportFormat']
      savePage(paperSel.value, marginSel.value)
      h.onPrefsChange(prefs)
    },
    close(): void {
      fonts.close()
      el.hidden = true
      el.inert = false
      settingsDirty = false
      updateDirty()
      setPageInert(false)
      if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus({ preventScroll: true })
    },
    /** 关闭、取消和 Esc 放弃这次修改。完成才写入。 */
    requestClose(): void {
      abandon()
    },
    refreshDocTags(): void {
      general.refreshDocTags()
    },
    get visible(): boolean {
      return !el.hidden
    },
    collect,
  }
}
