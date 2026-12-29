import { library } from '/src/library/sidebar.ts'
import { trashCurrentFile } from '/src/documents/history.ts'
import { connectActions, requireActions } from '/src/app/connect.ts'
import * as actions from '/src/editor/actions.ts'
import { selection, editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { welcomeState } from '/src/app/welcome.ts'
import { cur, tid, tabs } from '/src/documents/session.ts'
import { invoke } from '@tauri-apps/api/core'
import { activateBlock } from '/src/editor/activation.ts'
import { applyDocumentText } from '/src/documents/history.ts'
import { drawSpan, navTail, dragPlain } from '/src/editor/selection.ts'
import { toolsBar } from '/src/editor/selection-tools.ts'
import { overlay, srcMode, caretEl } from '/src/app/dom.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { handleEnter } from '/src/editor/keyboard.ts'
import { runInline } from '/src/editor/formatting.ts'
import { setViewMode } from '/src/editor/source.ts'
import { tidyDocument, insertDiagram, editDiagram, changeTextSize } from '/src/editor/writing-actions.ts'
import { baseCommands, openNavigator, commandPalette } from '/src/app/palette.ts'
import { showCard, phonePreview } from '/src/export/preview.ts'
import { applySlashCommand } from '/src/editor/completion.ts'
import { insertFootnote } from '/src/editor/insert.ts'
import { diagrams } from '/src/writing.ts'
import { modalLayerOpen } from '/src/editor/focus.ts'
import { newDoc, openDoc } from '/src/documents/open.ts'
import { toggleZenMode } from '/src/editor/modes.ts'
import { statusState, documentAlert, clearDocumentAlert } from '/src/app/status.ts'
import { closeTab, gotoTab } from '/src/documents/tabs.ts'
import { configState } from '/src/settings/preferences.ts'
import { toggleSidebar } from '/src/app/sidebar.ts'
import { openSettings, settingsPanel } from '/src/settings/controller.ts'
import { historyPanel, trashPanel, openHistory } from '/src/documents/history.ts'
import { fillWelcomeRecent } from '/src/documents/recent.ts'
import { searchState, searchPanel, openSearch, closeSearchPanel } from '/src/editor/search.ts'
import { ctxMenu, showEditorContextMenu } from '/src/editor/context-menu.ts'
import { uploadPanel } from '/src/sync/uploads.ts'
import { readingPanel } from '/src/settings/reading-panel.ts'
import { preparePrintStage, exportDocumentPng, openExport, exportPanel } from '/src/export/document.ts'
import { stageDocumentHtml } from '/src/export-html.ts'
import { renderDiagrams } from '/src/render-diagram.ts'
import { reopenClosedTab } from '/src/app/desktop.ts'
import { navigationKeys } from '/src/shortcuts.ts'
import { saveTab } from '/src/documents/save.ts'

export async function runWritingTests(testDocument, pagedDocument) {
  const send = (body) => fetch('/writing-result', { method: 'POST', body })
  const results = []
  const ck = (ok, label, info = '') =>
    results.push((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : ' ' + JSON.stringify(info)))
  requireActions()
  const originalEdit = actions.applyEdit
  connectActions()
  ck(typeof originalEdit === 'function' && actions.applyEdit === originalEdit, 'startup action bindings')
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const until = async selector => {
    for (let i = 0; i < 90; i++) {
      const found = document.querySelector(selector)
      if (found) return found
      await wait(20)
    }
    throw Error('未找到控件 ' + selector + ' ' + results.filter(r => r.startsWith('FAIL')).join(';'))
  }
  try {
    while (!welcomeState.shellReady || !cur()?.path) await wait(100)
    await wait(400)
    ck(!document.getElementById('app').hidden && getComputedStyle(document.getElementById('app')).opacity === '1' &&
      getComputedStyle(document.getElementById('zen-exit')).display === 'none' &&
      document.getElementById('statusbar').getBoundingClientRect().bottom === innerHeight,
      'ready frame shows a fully positioned shell without a false zen hint')
    const t = cur(),
      tab = t.id
    if (t.path !== testDocument) throw Error('bad path')
    ck(document.documentElement.dataset.sidebar === '0' && !configState.prefs.showOutline &&
      !document.getElementById('sidebar').getBoundingClientRect().width &&
      document.getElementById('docbar').getBoundingClientRect().bottom <= document.getElementById('topbar').getBoundingClientRect().bottom,
      'new profile gets single toolbar without docks')
    const centerY = el => {
      const r = el.getBoundingClientRect()
      return r.top + r.height / 2
    }
    const midpoint = centerY(document.getElementById('topbar'))
    const titleControls = ['#tabs .tab.cur .tab-name', '#tabs .tab.cur .tab-x', '#tab-add',
      '#icon-sidebar', '#icon-outline', '#icon-source', '#icon-split', '#icon-more']
    ck(titleControls.every(selector => {
      const el = document.querySelector(selector)
      return el?.offsetHeight && Math.abs(centerY(el) - midpoint) < 1
    }), 'macOS tabs and document actions share the titlebar center')
    const firstTab = document.querySelector('#tabs .tab.cur')
    const addButton = document.getElementById('tab-add')
    const addGap = addButton.getBoundingClientRect().left - firstTab.getBoundingClientRect().right
    ck(addGap >= 0 && addGap <= 10, 'new document button follows the single tab on first paint')
    ck(document.activeElement === proxy.ta && editorState.activeBlock === 0,
      'nonempty startup accepts IME input without an extra click')
    const read = () => invoke('get_document_text', { tab })
    const seed = '中文ABC,测试中文\n\n第二段文本\n\n```js\n中文A,中文\n```\n\n[中文ABC](https://demo.test)\n\n最后段'
    const activate = async (i = 0, pos = 0) => {
      await editorState.v.scrollToBlock(i)
      await activateBlock(i, await invoke('get_block_source', { tab, index: i }), pos)
      await wait(70)
    }
    const reset = async (text = seed) => {
      await applyDocumentText(t, text)
      await editorState.v.whenSettled()
      await activate()
    }
    // 只读状态、Esc 和当前标签切换都不应提前构造低频面板。
    const lazyPanels = [settingsPanel, readingPanel, searchPanel, exportPanel, historyPanel,
      trashPanel, uploadPanel, commandPalette, ctxMenu]
    const cold = () => lazyPanels.every(panel => !panel.visible && !panel.current)
    ck(cold(), 'cold start leaves nine panels unallocated')
    {
      const buttons = ['focus','typewriter','zen'].map(id => document.getElementById('status-' + id))
      const state = () => buttons.map(b => Number(b.getAttribute('aria-pressed') === 'true')).join('')
      const initial = await read()
      ck(buttons.every(b=>['none','normal'].includes(getComputedStyle(b,'::before').content) &&
        b.getAttribute('aria-description') && b.getAttribute('aria-keyshortcuts')), 'writing modes are labelled text toggles')
      for (const [i, button] of buttons.entries()) {
        button.dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'}))
        const tip = await until('.mode-tip')
        ck(tip.textContent.includes(['F8','F9','↩'][i]) && tip.getBoundingClientRect().right <= innerWidth,
          'writing mode hint and shortcut ' + i)
        button.dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'}))
      }
      for (const mask of ['000','100','010','110','001','101','011','111']) {
        for (const [i,button] of buttons.entries()) if (state()[i] !== mask[i]) button.click()
        const shown = document.getElementById('statusbar').offsetHeight > 0
        ck(state() === mask && shown === (mask[2] === '0') &&
          document.getElementById('scroller').classList.contains('typewriter') === (mask[1] === '1') &&
          document.getElementById('content').classList.contains('focus-mode') === (mask[0] === '1'),
          'independent writing modes ' + mask)
        if (!shown) {
          const exit = document.getElementById('zen-exit')
          if (mask === '001') {
            await wait(2800)
            ck(getComputedStyle(exit).visibility === 'hidden' && getComputedStyle(exit).pointerEvents === 'none',
              'zen hint fades without blocking the manuscript')
            window.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',clientY:innerHeight-5}))
            ck(exit.classList.contains('visible'), 'bottom edge recalls zen exit')
          }
          exit.click()
          ck(state() === mask.slice(0,2)+'0', 'zen exit preserves other modes ' + mask)
        }
      }
      buttons[0].click()
      buttons[1].click()
      ck(state()==='000' && (await read())===initial, 'writing modes leave Markdown unchanged')
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await gotoTab(tab)
    ck(cold() && !modalLayerOpen(), 'passive panel checks and tab refresh stay lazy')
    const escapePanel = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await openSearch()
    ck(searchPanel.visible && document.activeElement === searchPanel.get().input, 'first search focuses field')
    const field = searchPanel.get().input
    field.value = '原生'
    const pendingQuery = openSearch()
    field.value = '新关键词'
    field.dispatchEvent(new Event('input'))
    await pendingQuery
    ck(!searchState.searchBind && !searchState.searchHits.length, 'discard stale query during debounce')
    field.value = '原生'
    const closingQuery = openSearch()
    closeSearchPanel()
    await closingQuery
    ck(!searchState.searchBind && !searchState.searchHits.length, 'discard query after closing search')
    field.value = ''
    await openExport()
    ck(exportPanel.visible, 'first export opens dialog')
    ck([...exportPanel.get().el.querySelectorAll('.export-options strong')].map(el => el.textContent).join() ===
      '导出 HTML,导出 PDF,导出 PNG,导出 Word', 'four export formats share one picker')
    escapePanel()
    ck(!exportPanel.visible && !settingsPanel.current, 'escape closes export without creating settings')
    await openHistory()
    ck(historyPanel.visible, 'first history opens dialog')
    historyPanel.get().close()
    trashPanel.get().show()
    ck(trashPanel.visible, 'first trash opens dialog')
    trashPanel.get().close()
    uploadPanel.get().setTasks([{ name: '本地验证', state: 'queued', progress: 0 }])
    ck(uploadPanel.visible && uploadPanel.get().el.innerText.includes('本地验证'), 'first upload status shows local queue')
    uploadPanel.get().setTasks([])
    showEditorContextMenu(100, 100, editorState.v.nodeAt(0))
    ck(ctxMenu.visible, 'first context menu opens')
    ctxMenu.get().hide()
    readingPanel.get().show()
    ck(readingPanel.visible, 'reading popover can still mount')
    readingPanel.get().close()
    await openSettings('appearance')
    ck(settingsPanel.visible && modalLayerOpen(), 'settings first use blocks editor shortcuts')
    const popup = settingsPanel.get().el
    const popupRect = popup.getBoundingClientRect()
    ck(popupRect.left >= 10 && popupRect.top >= 40 && Math.abs(popupRect.left*2 + popupRect.width-innerWidth) < 2 &&
       document.getElementById('app').inert && document.querySelectorAll('.settings-backdrop').length === 1,
       'settings is a centered modal above the inert editor')
    const foot = popup.querySelector('.settings-page-foot')
    for (const category of popup.querySelectorAll('.settings-nav-item')) {
      category.click()
      const pane = popup.querySelector('.settings-content')
      const top = foot.getBoundingClientRect().top
      pane.scrollTop = pane.scrollHeight
      ck(pane.scrollWidth <= pane.clientWidth + 1 && top === foot.getBoundingClientRect().top &&
        foot.getBoundingClientRect().bottom <= popupRect.bottom && pane.getBoundingClientRect().bottom <= top + 1,
        'fixed modal actions and no horizontal clipping ' + category.dataset.category,
        [pane.scrollWidth,pane.clientWidth,top])
    }
    popup.querySelector('.settings-nav-item[data-category="appearance"]').click()
    const fontManager = popup.querySelector('#font-manager')
    const fontChoice = popup.querySelector('#reading-in-appearance select[aria-label="当前文稿字体"]')
    const defaultFace = popup.querySelector('select[aria-label="全局默认字体"]')
    const currentFont = fontChoice.value
    const savedDefault = localStorage.getItem('md-default-font')
    const savedReading = localStorage.getItem('md-reading-views')
    ck(defaultFace.value.includes('HarmonyOS Sans SC') && !currentFont &&
      fontChoice.selectedOptions[0].textContent.includes('跟随全局'),
      'HarmonyOS is the default and a new document inherits it')
    const currentText = await read()
    popup.querySelector('#reading-in-appearance > .font-manage').click()
    await until('#font-manager [data-font]')
    const sizes = [...popup.querySelectorAll('.reading-controls > *')].map(el => el.getBoundingClientRect())
    ck(sizes.length === 4 && sizes.every(r => r.height >= 32 && r.height === sizes[0].height && r.right <= popupRect.right),
      'four accessible equal height reading controls')
    const leftEdge = (el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)
    ck(Math.abs(leftEdge(fontManager.querySelector('[data-font]')) - leftEdge(fontManager.querySelector('.settings-note'))) < 1,
      'font names align with the result count')
    const fontSearch = fontManager.querySelector('input')
    fontSearch.value = 'PingFang SC'
    fontSearch.dispatchEvent(new Event('input', { bubbles: true }))
    const family = fontManager.querySelector('[data-font="PingFang SC"]')
    ck(!!family, 'installed macOS family available by name')
    family.focus()
    ck(popup.querySelector('.font-sample span').style.fontFamily.includes('PingFang SC') &&
      fontChoice.value === currentFont && cur().reading.fontFamily === currentFont &&
      localStorage.getItem('md-reading-views') === savedReading, 'keyboard font audition only changes sample')
    family.blur()
    ck(popup.querySelector('.font-sample span').style.fontFamily.includes('HarmonyOS Sans SC'), 'blur restores inherited preview')
    family.click()
    const presets = popup.querySelectorAll('.reading-presets button')
    const params = [[15,1.6,12,640],[16,1.625,8,820],[18,1.9,20,744]]
    for (const i of [0,2,1]) {
      presets[i].click()
      await wait(150)
      const r = cur().reading
      ck([r.fontSize,r.lineHeight,r.paraGap,r.colWidth].join() === params[i].join() &&
        r.fontFamily.includes('PingFang SC') && presets[i].getAttribute('aria-pressed') === 'true' &&
        (await read()) === currentText && localStorage.getItem('md-reading-views') === savedReading,
        'preset retains document font, text and persisted settings ' + i)
    }
    const gap = popup.querySelector('.reading-controls select[aria-label="段间距"]')
    gap.value = '0'
    gap.dispatchEvent(new Event('change',{bubbles:true}))
    ck(document.documentElement.style.getPropertyValue('--md-gap') === '0px' &&
      !popup.querySelector('.reading-presets button[aria-pressed=true]'), 'zero gap survives explicit setting')
    presets[1].click()
    ck(fontChoice.value.includes('PingFang SC') && cur().reading.fontFamily === fontChoice.value &&
      popup.querySelector('.font-sample span').style.fontFamily.includes('PingFang SC') &&
      (await read()) === currentText, 'local font preview changes no Markdown')
    fontManager.querySelector('.font-targets button').click()
    fontSearch.value = 'Kaiti SC'
    fontSearch.dispatchEvent(new Event('input', { bubbles: true }))
    fontManager.querySelector('[data-font="Kaiti SC"]').click()
    ck(defaultFace.value.includes('Kaiti SC') && fontChoice.value.includes('PingFang SC') &&
      getComputedStyle(document.getElementById('content')).fontFamily.includes('PingFang SC'),
      'global choice does not replace document override')
    fontChoice.value = ''
    fontChoice.dispatchEvent(new Event('change', { bubbles: true }))
    ck(!cur().reading.fontFamily && getComputedStyle(document.getElementById('content')).fontFamily.includes('Kaiti SC') &&
      localStorage.getItem('md-default-font') === savedDefault &&
      localStorage.getItem('md-reading-views') === savedReading, 'inherited preview waits for Done to persist')
    fontSearch.value = 'PingFang SC'
    fontSearch.dispatchEvent(new Event('input', { bubbles: true }))
    const star = fontManager.querySelector('[data-font="PingFang SC"]').nextElementSibling
    star.click()
    ck(star.getAttribute('aria-pressed') === 'true', 'favorite font marked')
    fontSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    ck(fontManager.hidden && settingsPanel.visible, 'font search escape preserves outer settings')
    settingsPanel.get().requestClose()
    ck(cur().reading.fontFamily === currentFont && configState.prefs.defaultFont.includes('HarmonyOS Sans SC') &&
      !configState.prefs.favoriteFonts.includes('PingFang SC') && localStorage.getItem('md-reading-views') === savedReading,
      'cancelling restores reading and favorite fonts')
    await openSettings('appearance')
    const paperRoot = document.documentElement
    const origPaper = paperRoot.dataset.paper
    const paperValue = localStorage.getItem('md-paper')
    for (const id of ['warm','dark','light','system']) {
      const button = settingsPanel.get().el.querySelector('.paper-options button[data-paper="'+id+'"]')
      button.click()
      const expected = id === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : id
      ck(button.getAttribute('aria-pressed') === 'true' && paperRoot.dataset.paper === expected &&
        localStorage.getItem('md-paper') === paperValue, 'paper preview before save '+id)
    }
    settingsPanel.get().el.querySelector('.paper-options button[data-paper="warm"]').click()
    const settingsSearch = settingsPanel.get().el.querySelector('.settings-search')
    settingsSearch.value = '自动保存'
    settingsSearch.dispatchEvent(new Event('input'))
    const settingsHit = settingsPanel.get().el.querySelector('.settings-result')
    settingsHit?.click()
    ck(settingsHit?.textContent.includes('自动保存') && document.activeElement.tagName === 'SELECT', 'settings search jumps to autosave')
    settingsPanel.get().requestClose()
    ck(paperRoot.dataset.paper === origPaper && localStorage.getItem('md-paper') === paperValue,
      'closing settings restores original paper')
    await openNavigator()
    ck(commandPalette.visible, 'first quick navigation opens')
    commandPalette.get().close()
    ck(lazyPanels.every(slot => slot.current && slot.current === slot.get() &&
      document.querySelectorAll('#' + slot.get().el.id).length === 1 && !slot.visible),
      'all nine panels close and reuse exactly one mounted instance')
    await wait(120)
    {
      const menu = document.querySelector('#more-menu')
      const trigger = document.querySelector('#icon-more')
      const sendKey = (el, key, isComposing = false) =>
        el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, cancelable: true, bubbles: true }))
      const ids = new Set(baseCommands.map(c => c.id))
      ck(ids.size === baseCommands.length && [...menu.querySelectorAll('[data-cmd]')].every(b => ids.has(b.dataset.cmd)), 'all More tools have unique palette commands')
      trigger.focus()
      sendKey(trigger, 'ArrowUp')
      ck(document.activeElement === menu.lastElementChild, 'More opens at last command with ArrowUp')
      sendKey(document.activeElement, 'ArrowUp')
      await wait(80)
      ck(document.activeElement === menu.lastElementChild.previousElementSibling, 'rapid menu navigation keeps the second key')
      sendKey(document.activeElement, 'Escape')
      ck(menu.hidden && document.activeElement === trigger && trigger.getAttribute('aria-expanded') === 'false', 'More Escape restores trigger')
      trigger.click()
      menu.querySelector('[data-cmd="find"]').click()
      await wait(60)
      ck(menu.hidden && searchPanel.visible && document.activeElement === searchPanel.get().input, 'More opens find without late focus theft')
      closeSearchPanel()
      const originalNotes = library.getNotes()
      library.setNotes(Array.from({ length: 65 }, (_, i) => ({
        title: '临时笔记' + i, path: '/temporary/note' + i + '.md', preview: '', modified_ms: 0, tags: [], starred: false,
      })))
      trigger.click()
      menu.querySelector('[data-cmd="command-palette"]').click()
      ck(commandPalette.visible && menu.hidden, 'More opens command palette')
      const paletteInput = commandPalette.get().el.querySelector('input')
      paletteInput.value = '临时笔记64'
      paletteInput.dispatchEvent(new Event('input'))
      await wait(90)
      ck(commandPalette.get().el.querySelector('.active')?.textContent.includes('临时笔记64'), 'palette finds note beyond first forty after outline refresh')
      commandPalette.get().close()
      library.setNotes(originalNotes)
      baseCommands.find(c => c.id === 'shortcuts').run()
      const help = document.querySelector('.tool-help')
      const filter = help.querySelector('input')
      const list = help.querySelector('.shortcut-list')
      ck(document.activeElement === filter && list.scrollHeight > list.clientHeight &&
        help.getBoundingClientRect().bottom <= innerHeight, 'shortcut help fits viewport and scrolls')
      const profile = help.querySelector('[aria-label="导航快捷键方案"]')
      ck(profile?.value === 'mo', 'default navigation shortcuts')
      const chooseProfile = async key => {
        profile.value = key
        profile.dispatchEvent(new Event('change'))
        for (let i = 0; profile.disabled && i < 80; i++) await wait(25)
        ck(document.activeElement === profile && !profile.disabled && localStorage.getItem('mo-typora-shortcuts') === (key === 'typora' ? '1' : '0'),
          'shortcut profile persists ' + key)
      }
      await chooseProfile('typora')
      ck(navigationKeys['quick-open'] === 'CmdOrCtrl+Shift+O' && navigationKeys['scroll-selection'] === 'CmdOrCtrl+J',
        'Typora navigation updates native and web shortcuts')
      await chooseProfile('mo')
      const shortcutStore = 'mo-command-prefs-v1'
      const prior = localStorage.getItem(shortcutStore)
      const findAssign = list.querySelector('[aria-label="自定义快捷键 · 查找 / 替换"]')
      findAssign.parentElement.querySelector('.shortcut-pin').click()
      findAssign.click()
      const picker = list.querySelector('select')
      picker.value = 'CmdOrCtrl+Shift+U'
      picker.dispatchEvent(new Event('change'))
      ck(JSON.parse(localStorage.getItem(shortcutStore)).keys.find === 'CmdOrCtrl+Shift+U', 'custom binding persists')
      filter.value = '撤销'
      filter.dispatchEvent(new Event('input'))
      ck(list.querySelectorAll('section > div:not([hidden])').length === 1, 'filter native undo shortcut')
      sendKey(filter, 'Escape', true)
      ck(help.isConnected, 'composing Escape does not dismiss shortcut help')
      sendKey(filter, 'Escape')
      ck(!help.isConnected && !modalLayerOpen(), 'shortcut help closes cleanly')
      proxy.ta.focus()
      proxy.ta.dispatchEvent(new KeyboardEvent('keydown', {key:'U', code:'KeyU', shiftKey:true, metaKey:true, bubbles:true, cancelable:true}))
      ck(searchPanel.visible && JSON.parse(localStorage.getItem(shortcutStore)).recent.includes('find'), 'custom shortcut dispatch and recent command')
      closeSearchPanel()
      baseCommands.find(c => c.id === 'command-palette').run()
      ck(commandPalette.get().el.querySelector('.command-group').textContent === '常用' &&
        commandPalette.get().el.querySelector('.active').textContent.includes('查找'), 'pinned action comes first without duplicates')
      commandPalette.get().close()
      if (prior == null) localStorage.removeItem(shortcutStore)
      else localStorage.setItem(shortcutStore, prior)
      baseCommands.find(c => c.id === 'edit-tags').run()
      await Promise.resolve()
      const tagInput = document.querySelector('.settings-tag-input')
      ck(!!tagInput && document.activeElement === tagInput, 'edit tags focuses tag field')
      tagInput.value = 'zhong'
      sendKey(tagInput, 'Enter', true)
      ck(tagInput.isConnected && tagInput.value === 'zhong', 'tag composition does not create premature chip')
      settingsPanel.get().requestClose()
      const removal = trashCurrentFile()
      const originalPath = t.path
      try {
        t.path = originalPath + '.renamed'
        document.querySelector('.modal-back .modal-actions button:last-child').click()
        await removal
      } finally {
        t.path = originalPath
      }
      ck(cur() === t && !!(await read()) && !modalLayerOpen(), 'trash dialog rejects a renamed target')
      proxy.ta.focus()
    }
    // 图表仍在正文的预挂载区，但要等滚近才加载。用实际窗口高度选块，兼容不同屏幕。
    const scroller = document.querySelector('#scroller')
    const column = document.querySelector('#content')
    const mainpane = document.querySelector('#mainpane')
    ck(getComputedStyle(scroller).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(mainpane).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(scroller).overflowY === 'auto', 'one opaque editor background and native scrolling')
    const wrapSource = '春天的河岸'.repeat(36) + '\n\n末行'
    await reset(wrapSource)
    const originalWidth = column.clientWidth
    const outsideHeight = editorState.v.nodeAt(0).offsetHeight
    const sized = () => editorState.v.blockFrame(0).height === editorState.v.nodeAt(0).offsetHeight &&
      editorState.v.blockFrame(1).top === editorState.v.nodeAt(0).offsetHeight
    try {
      scroller.style.maxWidth = Math.floor(originalWidth * 0.65) + 'px'
      for (let n = 0; n < 50 && !(sized() && editorState.v.nodeAt(0).offsetHeight > outsideHeight); n++) await wait(40)
      ck(sized() && column.clientWidth < originalWidth && editorState.v.nodeAt(0).offsetHeight > outsideHeight,
        'live narrow column reflows following paragraph')
    } finally { scroller.style.removeProperty('max-width') }
    for (let n = 0; n < 50 && !(sized() && column.clientWidth === originalWidth); n++) await wait(40)
    ck(sized() && column.clientWidth === originalWidth && (await read()) === wrapSource, 'restore column without text changes')
    const topbar = document.getElementById('topbar')
    const shelfHead = document.getElementById('shelf-head')
    ck(document.documentElement.dataset.platform === 'macos' &&
      getComputedStyle(topbar).height === '50px' && getComputedStyle(shelfHead).paddingTop === '40px',
      'macOS native title and shelf use final geometry')
    ck([topbar, shelfHead].every(el => getComputedStyle(el).transitionProperty === 'none'),
      'macOS launch geometry never transitions')
    const rows = Array.from({ length: 100 }, (_, i) => '第' + i + '段 · 江面')
    await reset(rows.join('\n\n'))
    const edge = scroller.getBoundingClientRect().bottom
    const index = rows.findIndex((_, i) => editorState.v.nodeAt(i)?.getBoundingClientRect().top > edge + 450)
    if (index < 0) throw Error('no overscan candidate')
    rows[index] = diagrams[0].text.trim()
    const withDiagram = rows.join('\n\n')
    await reset(withDiagram)
    await wait(650)
    const graphBlock = () => editorState.v.nodeAt(index)
    const pendingGraph = () => graphBlock()?.querySelector('.md-mermaid-pending')
    ck(pendingGraph()?.getBoundingClientRect().top > edge + 200 && !graphBlock()?.querySelector('svg'),
      'offscreen Mermaid mounted without rendering')
    const prep = await preparePrintStage()
    try {
      document.documentElement.dataset.nativePrint = '1'
      try {
        ck(prep.stage.offsetHeight > innerHeight && !!prep.stage.querySelector('.blk')?.offsetHeight &&
          !document.querySelector('#docbar').offsetHeight, 'native print stage has visible content without app chrome')
      } finally { delete document.documentElement.dataset.nativePrint }
      const html = await stageDocumentHtml(prep.stage, '图表', 'A4', 'normal')
      ck(!!prep.stage.querySelector('.md-mermaid svg') && html.includes('<svg') && html.includes('收到需求'),
        'offscreen diagram in print stage and standalone HTML')
    } finally { prep.cleanup() }
    ck(!!pendingGraph() && (await read()) === withDiagram, 'export preserves pending editor and source')
    await editorState.v.scrollToBlock(index)
    for (let n = 0; n < 100 && !graphBlock()?.querySelector('.md-mermaid svg'); n++) await wait(50)
    const svg = graphBlock()?.querySelector('.md-mermaid svg')
    ck(!!svg && (await read()) === withDiagram, 'scroll to diagram renders original source')
    const zoomGraph = graphBlock()?.querySelector('.diagram-zoom')
    zoomGraph?.click()
    ck(zoomGraph?.getAttribute('aria-pressed') === 'true' && editorState.viewMode === 'wysiwyg', 'zoom preview without switching view')
    zoomGraph?.click()
    ck(zoomGraph?.getAttribute('aria-pressed') === 'false' && (await read()) === withDiagram, 'restore diagram width preserves source')
    svg?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    ck(editorState.viewMode === 'wysiwyg' && !!document.querySelector('.object-tools[data-object="diagram"]'),
      'single click selects diagram without changing view')
    document.querySelector('.object-tools [data-object-action="edit"]')?.click()
    const atChart = () => editorState.viewMode === 'split' && srcMode.value.slice(srcMode.selectionStart).startsWith('flowchart')
    for (let n = 0; n < 50 && !atChart(); n++) await wait(40)
    ck(atChart(), 'explicit edit opens split source at diagram')
    const nodeStart = srcMode.value.indexOf('收到需求')
    srcMode.setRangeText('收到新稿', nodeStart, nodeStart + 4, 'end')
    srcMode.dispatchEvent(new InputEvent('input', { bubbles: true, data: '收到新稿', inputType: 'insertText' }))
    await editorState.lastEdit
    await editorState.v.scrollToBlock(index)
    const updated = () => graphBlock()?.querySelector('.md-mermaid svg')?.textContent.includes('收到新稿')
    for (let n = 0; n < 100 && !updated(); n++) await wait(50)
    ck(updated() && (await read()) === withDiagram.replace('收到需求', '收到新稿'), 'edited diagram replaces old preview')
    await doUndo()
    ck((await read()) === withDiagram, 'undo diagram edit restores exact document')
    await setViewMode('wysiwyg')
    await reset(diagrams[0].text.trim())
    const png = await exportDocumentPng()
    ck(png.length > 1000 && png[0] === 137 && png[1] === 80, 'diagram PNG export', png.length)
    await reset()
    {
      const tableDoc = '| 甲 | 乙 |\n|---|---|\n| 一 | 二 |\n| 三 | 四 |'
      await reset(tableDoc)
      const cell = editorState.v.nodeAt(0).querySelector('tbody td')
      showEditorContextMenu(110, 120, cell)
      const menu = ctxMenu.get().el
      const pickTool = name => [...menu.querySelectorAll('button')].find(b => b.firstElementChild?.textContent === name)
      ck(!!pickTool('删除此列') && !!pickTool('向右合并') && !!pickTool('本列居中'), 'table actions match clicked cell')
      menu.querySelector('button').dispatchEvent(new KeyboardEvent('keydown', {key:'End', bubbles:true}))
      await wait(50)
      ck(ctxMenu.visible && document.activeElement === menu.lastElementChild, 'context menu keyboard scroll stays open')
      pickTool('下方加一行')?.click()
      await editorState.lastEdit
      ck((await read()) === tableDoc.replace('| 三', '|  |  |\n| 三'), 'insert table row immediately below target', await read())
      await doUndo()
      ck((await read()) === tableDoc, 'one undo restores table')
      const chooseRewrite = async (name, accept) => {
        const dialog = await until('.modal-back .modal-actions')
        const confirm = dialog.lastElementChild
        ck(confirm.textContent.includes(name) && document.activeElement === dialog.firstElementChild, 'rewrite notice defaults to cancel '+name)
        ;(accept ? confirm : dialog.firstElementChild).click()
        await editorState.lastEdit
        await wait(60)
      }
      for (const accept of [false,true]) {
        const first = editorState.v.nodeAt(0).querySelector('tbody td')
        showEditorContextMenu(110,120,first)
        pickTool('向右合并').click()
        await chooseRewrite('合并', accept)
        ck(accept ? (await read()).includes('colspan="2"') : (await read()) === tableDoc, 'merge decision '+accept, await read())
      }
      await doUndo()
      ck((await read()) === tableDoc, 'merge undo restores original markdown')
      for (const approve of [false, true]) {
        const grip = await until('#content .blk .col-resize')
        grip.dispatchEvent(new PointerEvent('pointerdown', {pointerId:12,button:0,clientX:80,bubbles:true}))
        window.dispatchEvent(new PointerEvent('pointermove', {pointerId:12,clientX:120}))
        window.dispatchEvent(new PointerEvent('pointerup', {pointerId:12,clientX:120}))
        await chooseRewrite('写入列宽', approve)
        const raw = await read()
        ck(approve ? raw.startsWith(tableDoc) && raw.includes('<!-- mo-cols:') : raw === tableDoc,
          'column width write decision ' + approve, raw)
      }
      await doUndo()
      ck((await read()) === tableDoc, 'column width undo restores exact markdown')
      const picture = '![图](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)'
      await reset(picture + ' ' + picture)
      const images = editorState.v.nodeAt(0).querySelectorAll('img')
      if (images[1]) showEditorContextMenu(140, 120, images[1])
      ck(!!pickTool('自定义宽度…') && !!pickTool('修改图片路径…') && !!pickTool('编辑图注…'), 'image tools reachable')
      pickTool('宽度 240 px')?.click()
      await chooseRewrite('设置宽度', false)
      ck((await read()) === picture + ' ' + picture, 'cancel conversion preserves both images')
      showEditorContextMenu(140, 120, images[1])
      pickTool('宽度 240 px')?.click()
      await chooseRewrite('设置宽度', true)
      const resized = '<img src="' + picture.slice(picture.indexOf('(') + 1, -1) + '" alt="图" width="240">'
      ck((await read()) === picture + ' ' + resized, 'second duplicate image resized alone', await read())
      await doUndo()
      ck((await read()) === picture + ' ' + picture, 'one undo restores both markdown images')
      ctxMenu.get().hide()
      // 只代替系统选文件，后续使用真机 Tauri 写入、文稿更新、磁盘字节回读和撤销。
      const click = HTMLInputElement.prototype.click
      const bytes = Uint8Array.from(atob(picture.split(',')[1].slice(0,-1)), c => c.charCodeAt(0))
      try {
        HTMLInputElement.prototype.click = function () {
          if (this.type !== 'file') return click.call(this)
          Object.defineProperty(this, 'files', { value: [new File([bytes], '验证.gif', {type:'image/gif'})] })
          this.dispatchEvent(new Event('change'))
        }
        const second = editorState.v.nodeAt(0).querySelectorAll('img')[1]
        showEditorContextMenu(140, 120, second)
        pickTool('替换图片…').click()
        for (let i = 0; i < 60 && (await read()) === picture + ' ' + picture; i++) await wait(30)
      } finally { HTMLInputElement.prototype.click = click }
      const replaced = await read()
      const rel = replaced.slice(picture.length + 1).match(/^!\[图\]\((.+\.gif)\)$/)?.[1]
      ck(!!rel && replaced.startsWith(picture + ' '), 'real replacement targets second image only', replaced)
      if (rel) {
        const saved = new Uint8Array(await invoke('read_doc_image', {tab, src:rel}))
        ck(saved.length === bytes.length && bytes.every((v,i) => v === saved[i]), 'replacement image bytes round trip')
        await doUndo()
        ck((await read()) === picture + ' ' + picture, 'replacement undo restores exact markdown')
      }
      await reset()
    }
    const snapshot = { tab, key: 'roundtrip-native', path: testDocument, title: '中文快照' }
    await invoke('write_draft', snapshot)
    const draft = await invoke('read_draft', { key: snapshot.key })
    ck(draft?.text === seed && draft.path === testDocument, 'native draft snapshot roundtrip')
    const rejected = await invoke('write_draft', { ...snapshot, path: testDocument + '.stale' }).then(() => false, () => true)
    ck(rejected && (await invoke('read_draft', { key: snapshot.key }))?.text === seed, 'stale draft path rejected')
    await invoke('delete_draft', { key: snapshot.key })
    ck(!(await invoke('read_draft', { key: snapshot.key })), 'native draft retired')
    proxy.ta.focus()
    window.dispatchEvent(new Event('blur'))
    proxy.ta.blur()
    window.dispatchEvent(new Event('focus'))
    ck(document.activeElement === proxy.ta, 'reactivation restores same editor')
    const foreign = document.createElement('input')
    document.body.append(foreign)
    window.dispatchEvent(new Event('blur'))
    foreign.focus()
    window.dispatchEvent(new Event('focus'))
    ck(document.activeElement === foreign, 'reactivation respects another field')
    foreign.remove()
    proxy.ta.focus()
    selection.spanSel = { aBlock: 0, aRaw: 5, fBlock: 0, fRaw: 0 }
    await drawSpan()
    await wait(80)
    ck(!toolsBar.hidden, 'selection toolbar', [
      toolsBar.hidden,
      document.activeElement.className,
      overlay.querySelectorAll('.md-sel').length,
    ])
    toolsBar.querySelector('[data-action=bold]').click()
    await wait(100)
    await editorState.lastEdit
    ck((await read()).startsWith('**中文ABC**'), 'reverse drag bold', await read())
    await doUndo()
    ck((await read()) === seed, 'single undo', await read())
    await activate(1, 3)
    selection.spanSel = { aBlock: 0, aRaw: 0, fBlock: 1, fRaw: 3 }
    await runInline('bold')
    await editorState.lastEdit
    ck((await read()).includes('**第二段**') && (await read()).startsWith('**中文ABC'), 'multi bold', await read())
    await doUndo()
    ck((await read()) === seed, 'multi undo', await read())
    await activate(0, 2)
    await setViewMode('source')
    ck(srcMode.selectionStart === 2, 'source position', srcMode.selectionStart)
    await setViewMode('split')
    await wait(120)
    const handle = document.querySelector('#writing-divider')
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }))
    await wait(80)
    const ratio = srcMode.offsetWidth / document.querySelector('#mainpane').clientWidth
    ck(Math.abs(ratio - 0.72) < 0.015, 'split size', ratio)
    handle.dispatchEvent(new MouseEvent('dblclick'))
    await setViewMode('wysiwyg')
    await wait(150)
    proxy.ta.focus()
    const reopen = new KeyboardEvent('keydown', { key: 'T', code: 'KeyT', shiftKey: true, metaKey: true, bubbles: true, cancelable: true })
    proxy.ta.dispatchEvent(reopen)
    await wait(80)
    ck(reopen.defaultPrevented && !document.querySelector('.writing-tidy') && (await read()) === seed, 'reopen key cannot rewrite Chinese prose')
    const cancelled = tidyDocument()
    const cancel = await until('.writing-tidy [data-action="cancel"]')
    ck((await read()) === seed, 'tidy preview leaves markdown untouched')
    cancel.click()
    await cancelled
    ck((await read()) === seed, 'cancel tidy preview')
    const applying = tidyDocument()
    const confirm = await until('.writing-tidy [data-action="apply"]')
    confirm.click()
    await applying
    ck((await read()) === seed.replace('中文ABC,测试中文', '中文 ABC，测试中文'), 'tidy', await read())
    await doUndo()
    ck((await read()) === seed, 'tidy undo', await read())
    const mixed = '第1章,出发!\r\n\r\n第二段Mo正文,示例。 `第1章` [链接2](https://example.org/a) $A中文$\r\n\r\n最后3行。'
    await reset(mixed)
    await setViewMode('source')
    const end = srcMode.value.indexOf('最后')
    srcMode.setSelectionRange(0, end, 'backward')
    const ranged = tidyDocument()
    const opts = await until('.writing-tidy select')
    ck(opts.value === 'selection', 'reverse range defaults to selection')
    const tidyRows = document.querySelectorAll('.tidy-lines input')
    ck(tidyRows.length === 2, 'preview filters changes by selection', tidyRows.length)
    tidyRows[0]?.click()
    document.querySelector('.writing-tidy [data-action="apply"]').click()
    await ranged
    ck((await read()) === mixed.replace('第二段Mo正文,示例', '第二段 Mo 正文，示例'), 'partial tidy preserves links math code and CRLF', await read())
    await doUndo()
    ck((await read()) === mixed, 'partial tidy one undo')
    await setViewMode('wysiwyg')
    await reset()

    await openNavigator()
    ck(
      commandPalette.visible && commandPalette.get().el.querySelectorAll('.command-row').length >= 4,
      'jump no headings',
      commandPalette.get().el.innerText,
    )
    commandPalette.get().close()
    await activate(0, 2)
    selection.spanSel = { aBlock: 0, aRaw: 0, fBlock: 0, fRaw: 2 }
    await showCard()
    ck(document.querySelector('.writing-preview canvas')?.width === 880, 'quote')
    document.querySelector('.writing-preview')?.close()
    await wait(80)
    await phonePreview()
    ck(document.querySelectorAll('.writing-publish button').length === 3, 'platform actions')
    ck(
      document.querySelector('.writing-preview iframe')?.offsetWidth === 375,
      'phone',
      document.querySelector('.writing-preview iframe')?.offsetWidth,
    )
    document.querySelector('.writing-preview')?.close()
    for (const mode of ['wysiwyg','source','split']) {
      const raw = '江南🌿的风\r\n\r\n第二段\n\n旧注[^1]\n\n[^1]: 说明'
      await reset(raw)
      await activate(0, 4)
      if (mode !== 'wysiwyg') {
        await setViewMode(mode)
        srcMode.focus()
        srcMode.setSelectionRange(4, 4)
      }
      const header = document.querySelector('#topbar').getBoundingClientRect()
      const tools = document.querySelector('#docbar').getBoundingClientRect()
      ck(Math.abs((header.top+header.bottom)-(tools.top+tools.bottom)) < 2, 'toolbar center in '+mode)
      await insertFootnote()
      await editorState.lastEdit
      const result = '江南🌿[^2]' + raw.slice(4) + '\r\n\r\n[^2]: '
      ck((await read())===result, 'footnote preserves mixed newlines and prior numbering '+mode)
      await doUndo()
      ck((await read())===raw, 'one undo retires reference and definition '+mode)
      await doRedo()
      ck((await read())===result, 'one redo reinserts the entire footnote '+mode)
      if (mode !== 'wysiwyg') await setViewMode('wysiwyg')
    }
    {
      const choose = async width => {
        if (document.querySelector('#more-menu').hidden) document.querySelector('#icon-more').click()
        const option = document.querySelector('#more-menu [data-width="' + width + '"]')
        option.click()
        await wait(70)
        ck(option.getAttribute('aria-checked') === 'true', 'page width selected ' + width)
        return document.querySelector('#content').clientWidth
      }
      const initial = await choose('default')
      const wide = await choose('wide')
      const full = await choose('full')
      ck(initial <= wide && wide <= full && full === document.querySelector('#spacer').clientWidth - 44 &&
        await choose('default') === initial, 'page width uses available pane', { initial, wide, full })
      if (!document.querySelector('#more-menu').hidden) document.querySelector('#icon-more').click()
      const map = diagrams.find(d => d.cmd === 'mermaid-mindmap').text
      await reset('开头')
      await insertDiagram(map)
      proxy.ta.blur()
      document.querySelector('#scroller').dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true, clientY: editorState.v.nodeAt(2).getBoundingClientRect().bottom + 20,
      }))
      await wait(80)
      ck(document.activeElement === proxy.ta && editorState.activeBlock === 2, 'blank click reuses existing paragraph after mindmap')
      type('下文')
      await editorState.lastEdit
      ck(await read() === '开头\n\n' + map + '\n\n下文', 'type directly after mindmap', await read())
      await reset(map)
      const zoom = await until('#content .diagram-zoom')
      for (const label of ['还原', '放大']) {
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        zoom.dispatchEvent(down)
        zoom.click()
        await wait(80)
        ck(down.defaultPrevented && zoom.textContent === label && !caretEl.getBoundingClientRect().height &&
          await read() === map, 'no text caret on diagram control ' + label)
      }
      proxy.ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      await navTail
      await editorState.lastEdit
      ck(editorState.atDocumentEnd && await read() === map, 'down arrow leaves final diagram without changing Markdown')
      type('下文')
      await editorState.lastEdit
      await doUndo()
      ck(await read() === map, 'undo leaves saved diagram intact')
      await activate(0)
      await until('#content .diagram-zoom')
      const bottom = editorState.v.nodeAt(0).getBoundingClientRect().bottom
      document.querySelector('#scroller').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: bottom + 20 }))
      for (let n = 0; n < 50 && editorState.activeBlock !== 1; n++) await wait(20)
      await editorState.lastEdit
      await wait(80)
      ck(editorState.activeBlock === 1 && caretEl.getBoundingClientRect().top >=
        editorState.v.nodeAt(0).getBoundingClientRect().bottom - 1, 'caret below saved mindmap', editorState.activeBlock)
      type('继续')
      await editorState.lastEdit
      ck(await read() === map + '\n\n继续', 'continue below saved mindmap', await read())
    }
    // 通过真实布局命中的空白区域派发，覆盖短文滚动区、长文底部和分栏预览。
    const clickEnd = async (options = {}) => {
      const bounds = scroller.getBoundingClientRect()
      const last = editorState.v.nodeAt(editorState.v.metaCount() - 1)
      const clientY = Math.floor(bounds.bottom - 28)
      const clientX = Math.floor(bounds.right - 68)
      const target = document.elementFromPoint(clientX, clientY)
      if (!target || (last && clientY <= last.getBoundingClientRect().bottom))
        throw Error('no blank space below last block ' + target?.id)
      const event = new MouseEvent('mousedown', { clientX, clientY, bubbles: true, cancelable: true, ...options })
      target.dispatchEvent(event)
      await wait(55)
      return event.defaultPrevented
    }
    {
      const map = diagrams.find(d => d.cmd === 'mermaid-mindmap').text
      const image = '![图](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)'
      for (const [name, raw] of [
        ['text', '第一行\n\n第二行😀'], ['single character', '字'], ['image', image],
        ['table', '|甲|乙|\n|---|---|\n|1|2|'], ['code', '```js\nlet a = 1\n```'],
        ['list', '- 甲\n- 乙'], ['heading', '# 最后一节'], ['quote', '> 引用'],
        ['video', map + '\n\n哈哈\n\n的哇大\n\n的哇大\n\n的哇大'],
      ]) {
        await reset(raw)
        if (name === 'video') await until('#content .diagram-zoom')
        if (name === 'image') await until('#content .blk img')
        const n = editorState.v.metaCount()
        const rev = t.rev
        const handled = await clickEnd()
        await clickEnd()
        const box = editorState.v.nodeAt(n - 1).getBoundingClientRect()
        const caret = caretEl.getBoundingClientRect()
        ck(handled && document.activeElement === proxy.ta && editorState.atDocumentEnd && caret.height > 0 &&
          caret.top >= box.bottom - 1 && Math.abs(caret.left - box.left - 16) < 2 &&
          t.rev === rev && await read() === raw, 'document end click twice ' + name, { caret, box, n })
        type('继续输入')
        await editorState.lastEdit
        ck(await read() === raw + '\n\n继续输入' && editorState.activeBlock === n,
          'document end input ' + name, await read())
        await doUndo()
        ck(await read() === raw, 'document end single undo ' + name, await read())
      }
      await reset('切换前')
      await clickEnd()
      await newDoc()
      const other = tid()
      await gotoTab(tab)
      ck(editorState.atDocumentEnd && document.activeElement === proxy.ta, 'document end restored on tab switch')
      type('切换后')
      await editorState.lastEdit
      ck(await read() === '切换前\n\n切换后' && await invoke('get_document_text', { tab: other }) === '',
        'document end input belongs to restored tab', await read())
      await closeTab(other)
      await reset('保存前')
      await activate(0, 3)
      handleEnter(false)
      await editorState.lastEdit
      await clickEnd()
      ck(await saveTab(t, false) && editorState.atDocumentEnd && !t.dirty,
        'document end survives saving empty paragraph')
      type('保存后')
      await editorState.lastEdit
      ck(await read() === '保存前\n\n保存后', 'document end typing after save', await read())
      await reset('文末甲')
      await clickEnd()
      type('一')
      type('二')
      type('三')
      await editorState.lastEdit
      ck(await read() === '文末甲\n\n一二三', 'fast typing at document end', await read())
      await reset('原稿\r\n')
      await setViewMode('split')
      await wait(100)
      await clickEnd()
      const input = proxy.ta
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.setRangeText('中文', input.selectionStart, input.selectionEnd, 'end')
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
      await editorState.lastEdit
      ck(await read() === '原稿\r\n\r\n中文' && srcMode.value === '原稿\n\n中文',
        'split IME and CRLF at document end', await read())
      await setViewMode('wysiwyg')
      await reset('正文\n\n')
      await clickEnd()
      const { replaceEditorText } = await import('/src/editor/clipboard.ts')
      await replaceEditorText('粘贴')
      ck(await read() === '正文\n\n粘贴', 'paste at document end reuses trailing lines', await read())
      await reset('首段\n\n尾段')
      const { setReadOnly } = await import('/src/editor/modes.ts')
      await setReadOnly(true)
      ck(!await clickEnd() && editorState.activeBlock === 0, 'read only document end ignores click')
      await setReadOnly(false)
      await wait(70)
      ck(!await clickEnd({button: 2}) && !await clickEnd({shiftKey: true}) &&
        editorState.activeBlock === 0 && await read() === '首段\n\n尾段', 'document end ignores right and shift clicks')
      const long = Array.from({ length: 100 }, (_, i) => '段落' + i).join('\n\n')
      await reset(long)
      await editorState.v.scrollToBlock(99)
      await wait(100)
      scroller.scrollTop = scroller.scrollHeight
      await wait(100)
      await clickEnd()
      ck(editorState.atDocumentEnd && caretEl.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().bottom,
        'scrollable document end shows next line')
      type('新段')
      await editorState.lastEdit
      ck(await read() === long + '\n\n新段', 'long document end appends once')
      await applyDocumentText(t, '')
      await editorState.v.whenSettled()
      proxy.ta.blur()
      await clickEnd()
      ck(document.activeElement === proxy.ta && await read() === '', 'empty document end restores input')
      type('第一段')
      await editorState.lastEdit
      ck(await read() === '第一段', 'empty document end has no leading whitespace')
    }
    for (const name of ['临时改名', 'native']) {
      if (name === 'native') document.querySelector('#tabs .cur .tab-main').dispatchEvent(new MouseEvent('dblclick'))
      else {
        document.querySelector('#icon-more').click()
        document.querySelector('#more-menu [data-cmd="rename"]').click()
      }
      const field = await until('.modal-back input')
      field.value = name
      document.querySelector('.modal-back .confirm-action').click()
      for (let i = 0; i < 60 && document.querySelector('#tabs .cur .tab-name').textContent !== name; i++) await wait(25)
      ck(t.path.endsWith('/' + name + '.md') && document.querySelector('#tabs .cur .tab-name').textContent === name, 'rename updates path and tab ' + name, t.path)
    }
    await reset('/flow')
    await applySlashCommand('mermaid-flow', { start: 0, query: 'flow' })
    ck((await read()).startsWith('```mermaid'), 'slash diagram', await read())
    await doUndo()
    ck((await read()) === '/flow', 'diagram undo', await read())
    await reset(seed)
    await insertDiagram(diagrams[0].text)
    ck((await read()).includes('flowchart') && (await read()).includes('第二段文本'), 'command diagram', await read())
    await doUndo()
    ck((await read()) === seed, 'command undo')
    await reset()
    await activate(0, 2)
    selection.spanSel = { aBlock: 0, aRaw: 0, fBlock: 0, fRaw: 2 }
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [], getData: (k) => (k === 'text/plain' ? 'https://demo.test/q(a)' : '') },
    })
    ck(!modalLayerOpen(), 'first launch does not block the editor')
    proxy.ta.dispatchEvent(event)
    await editorState.lastEdit
    ck((await read()).startsWith('[中文](https://demo.test/q%28a%29)'), 'smart paste', await read())
    await doUndo()
    ck((await read()) === seed, 'paste undo')
    // 同字相邻时，光标决定本次插入所属位置。确认、回声和撤销还原均核对 Rust 真文稿。
    {
      const {caretBoundary} = await import('/src/caret-boundary.ts')
      const {stepCaret} = await import('/src/editing.ts')
      const raw = '中文𠮷👩‍💻雨é后。'
      const edges = [0,1,2,4,9,10,12,13,14]
      await reset(raw)
      for (const [i, at] of edges.entries()) {
        await activate(0,at)
        ck(caretBoundary(raw, at) === at && proxy.ta.selectionStart === at &&
          stepCaret(raw, at, 1) === (edges[i+1] ?? raw.length) &&
          stepCaret(raw, at, -1) === (edges[i-1] ?? 0), 'WebKit grapheme boundary ' + at)
      }
      for (const mode of ['wysiwyg','source','split']) {
        await setViewMode('wysiwyg')
        await reset('春江潮水。')
        await activate(0,4)
        if(mode !== 'wysiwyg') await setViewMode(mode)
        const field = mode === 'wysiwyg' ? proxy.ta : srcMode
        field.focus()
        const event = (type,data='') => field.dispatchEvent(new CompositionEvent(type,{data,bubbles:true}))
        field.setSelectionRange(1,3,'backward')
        event('compositionstart','江潮')
        event('compositionupdate','ni')
        field.setRangeText('',1,3,'end')
        event('compositionend')
        await editorState.lastEdit
        ck((await read()) === '春江潮水。' && field.value === '春江潮水。' && field.selectionStart === 1 &&
          field.selectionEnd === 3 && field.selectionDirection === 'backward', mode+' cancel preserves reverse selection')
        field.setSelectionRange(4,4)
        event('compositionstart')
        field.setRangeText('。',4,4,'end')
        event('compositionend','。')
        await Promise.resolve()
        field.dispatchEvent(new InputEvent('input',{data:'。',inputType:'insertFromComposition',bubbles:true}))
        await editorState.lastEdit
        ck((await read()) === '春江潮水。。' && field.selectionStart === 5, mode+' repeated punctuation insertion point')
        await doUndo()
        ck((await read()) === '春江潮水。' && field.selectionStart === 4,mode+' repeated punctuation undo position')
        await doRedo()
        ck((await read()) === '春江潮水。。' && field.selectionStart === 5,mode+' repeated punctuation redo position')
      }
      await setViewMode('wysiwyg')
    }
    // 一次性连续送入多笔，故意不等 IPC，确保差分捕获各笔当时的光标。
    {
      const burst = Array.from({ length: 48 }, (_, i) => ['春', '。', '👩‍💻', '江', '江', '𠮷', 'é', '雨后'][i % 8])
      await reset('甲。\n\n末段不动')
      await activate(0,1)
      const field = proxy.ta
      for (const text of burst) {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        field.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'pin' }))
        field.setRangeText(text,field.selectionStart,field.selectionEnd,'end')
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }))
        field.dispatchEvent(new InputEvent('input', {bubbles:true, data:text, inputType:'insertFromComposition'}))
      }
      await editorState.lastEdit
      const expected = i => '甲' + burst.slice(0,i).join('') + '。\n\n末段不动'
      ck((await read()) === expected(burst.length) && field.selectionStart === 1+burst.join('').length,
        '48 queued confirmations preserve order, suffix and caret')
      let undoOK = true, redoOK = true
      for (let i=burst.length-1;i>=0;i--) {
        await doUndo()
        if ((await read()) !== expected(i)) undoOK = false
      }
      for (let i=1;i<=burst.length;i++) {
        await doRedo()
        if ((await read()) !== expected(i)) redoOK = false
      }
      ck(undoOK, '48 queued undo steps each restore one committed string')
      ck(redoOK, '48 queued redo steps each restore one committed string')
    }
    await reset('ABC\n\nDEF')
    await activate(0, 3)
    function type(s) {
      const el = proxy.ta
      el.setRangeText(s, el.selectionStart, el.selectionEnd, 'end')
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: s, inputType: 'insertText' }))
    }
    handleEnter(false)
    type('甲')
    type('乙')
    await editorState.lastEdit
    ck((await read()) === 'ABC\n\n甲乙\n\nDEF', 'fast enter', await read())
    await reset('ABCDE\n\nXYZ')
    await activate(0, 2)
    handleEnter(false)
    type('X')
    type('Y')
    await editorState.lastEdit
    ck((await read()) === 'AB\n\nXYCDE\n\nXYZ', 'fast middle enter', await read())
    await reset('ABCDE\n\nXYZ')
    await activate(0, 3)
    selection.spanSel = { aBlock: 0, aRaw: 0, fBlock: 0, fRaw: 3 }
    proxy.ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    proxy.ta.setRangeText('中文', 3, 3, 'end')
    proxy.ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
    await editorState.lastEdit
    ck((await read()) === '中文DE\n\nXYZ', 'IME replace', await read())
    await reset('甲乙')
    await activate(0, 1)
    void runInline('bold')
    type('立即')
    await editorState.lastEdit
    ck((await read()) === '甲**立即**乙', 'immediate bold typing', await read())
    await reset('正文')
    await activate(0, 2)
    type('A')
    void runInline('italic')
    type('新')
    await editorState.lastEdit
    ck((await read()) === '正文A*新*', 'format between keystrokes', await read())
    await reset('甲乙')
    await activate(0, 1)
    await setViewMode('source')
    void runInline('bold')
    srcMode.setRangeText('源码', srcMode.selectionStart, srcMode.selectionEnd, 'end')
    srcMode.dispatchEvent(new InputEvent('input', { bubbles: true, data: '源码', inputType: 'insertText' }))
    await editorState.lastEdit
    ck((await read()) === '甲**源码**乙', 'immediate source bold', await read())
    await setViewMode('wysiwyg')
    await reset('第一段\n\n第二段\n\n第三段')
    await activate(1, 2)
    const key = (key, options = {}) =>
      proxy.ta.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
    key('ArrowUp', { altKey: true })
    await editorState.lastEdit
    ck((await read()) === '第二段\n\n第一段\n\n第三段', 'move paragraph', await read())
    await doUndo()
    ck((await read()) === '第一段\n\n第二段\n\n第三段', 'move undo', await read())
    await activate(1, 2)
    selection.spanSel = { aBlock: 1, aRaw: 2, fBlock: 1, fRaw: 0 }
    key('(')
    await editorState.lastEdit
    ck((await read()).includes('(第二)段'), 'surround selection', await read())
    await reset('# 章一\n\ntext\n\n## 章二\n\nmore')
    await openNavigator()
    ck(commandPalette.get().el.querySelectorAll('.command-row').length === 2, 'headings only', commandPalette.get().el.innerText)
    commandPalette.get().el.querySelectorAll('.command-row')[1]?.click()
    await wait(200)
    ck(editorState.activeBlock === 2, 'heading jump', editorState.activeBlock)
    await reset('甲\n\n乙')
    await activate(1, 1)
    selection.spanSel = { aBlock: 0, aRaw: 0, fBlock: 1, fRaw: 1 }
    proxy.ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    proxy.ta.setRangeText('丙', 1, 1, 'end')
    proxy.ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '丙' }))
    await editorState.lastEdit
    ck((await read()) === '丙', 'multi IME replace', await read())
    await doUndo()
    ck((await read()) === '甲\n\n乙', 'multi IME undo', await read())
    await reset('空白\n\n末行')
    await activate(0, 2)
    handleEnter(false)
    handleEnter(false)
    type('😀')
    await editorState.lastEdit
    const twice = await read()
    ck(twice.replaceAll('\u200b', '') === '空白\n\n\n\n😀\n\n末行', 'rapid double enter', twice)
    await reset('已有\n\n' + diagrams[0].text + '\n\n结束')
    await activate(0, 2)
    const chartSource = await read()
    const wasPending = !!editorState.v.nodeAt(1)?.querySelector('code.language-mermaid')
    proxy.ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    for (const data of ['s', 'so', 'sou', 'soug', 'sougou']) {
      proxy.ta.dispatchEvent(new CompositionEvent('compositionupdate', { data, bubbles: true }))
      await wait(45)
    }
    await wait(250)
    ck(!wasPending || !editorState.v.nodeAt(1)?.querySelector('.md-mermaid svg'), 'no new diagram during paused preedit')
    ck((await read()) === chartSource, 'preedit near diagram leaves source untouched')
    proxy.ta.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true }))
    const chartReady = () => !!editorState.v.nodeAt(1)?.querySelector('.md-mermaid svg')
    for (let i = 0; i < 100 && !chartReady(); i++) await wait(50)
    ck(chartReady() && (await read()) === chartSource, 'diagram renders after preedit with source intact')
    {
      // 让组字恰好开始于异步渲染之后，确保未完成的页面不能抢先挂图。
      const { renderDiagram } = await import('/src/render-diagram.ts')
      const stage = document.createElement('pre')
      const code = document.createElement('code')
      code.className = 'language-mermaid'
      code.textContent = 'flowchart LR\n  A[起点] --> B[终点]'
      stage.append(code)
      const box = document.createElement('div')
      box.style.cssText = 'position:absolute;left:-10000px;top:0;width:500px'
      box.append(stage)
      document.body.append(box)
      let checks = 0
      let blocked = false
      try {
        await renderDiagram(code, () => true, undefined, async () => {
          if (++checks === 2) {
            await wait(75)
            blocked = box.contains(code) && !box.querySelector('svg')
          }
        })
        ck(blocked && !!box.querySelector('.md-mermaid svg'), 'inflight diagram awaits editor idle before swapping DOM')
      } finally { box.remove() }
    }
    await editDiagram(1)
    ck(
      editorState.viewMode === 'split' && srcMode.value.slice(srcMode.selectionStart).startsWith('flowchart'),
      'diagram source cursor',
      srcMode.selectionStart,
    )
    await setViewMode('wysiwyg')
    await reset()
    const oldSize = t.reading.fontSize
    changeTextSize(1)
    ck(t.reading.fontSize === oldSize + 1, 'document text size')
    changeTextSize(0)
    // 同一事件循环内模拟 IME 回声与紧跟的输入，避免把新键误作回声丢弃。
    await reset('文字')
    await activate(0, 1)
    const ta = proxy.ta
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ta.setRangeText('中', 1, 1, 'end')
    ta.dispatchEvent(new CompositionEvent('compositionend', { data: '中', bubbles: true }))
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '中' }))
    type('A')
    await editorState.lastEdit
    ck((await read()) === '文中A字', 'IME then ASCII', await read())
    await doUndo()
    ck((await read()) === '文中字', 'IME undo boundary', await read())
    await doRedo()
    ck((await read()) === '文中A字', 'IME redo boundary', await read())
    // 有真实预编辑更新和确认回声时，确认文字只能出现一次。
    await reset('春江。\n\n| 字 | 意 |\n|---|---|\n| 雨 | 水 |')
    await activate(0, 2)
    const tabNode = document.querySelector('#tabs .tab.cur')
    const table = editorState.v.nodeAt(1)?.querySelector('table')
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'chao' }))
    ta.setRangeText('潮', 2, 2, 'end')
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '潮' }))
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '潮' }))
    await editorState.lastEdit
    ck((await read()).startsWith('春江潮。\n\n') && ta.selectionStart === 3, 'preedit commit once with caret')
    ck(!!table && editorState.v.nodeAt(1)?.querySelector('table') === table, 'adjacent table survives IME')
    ck(!!tabNode && document.querySelector('#tabs .tab.cur') === tabNode, 'dirty tab survives IME')
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'yu' }))
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
    await editorState.lastEdit
    ck((await read()).startsWith('春江潮。\n\n') && !proxy.ime.isComposing, 'cancel preedit keeps committed text')
    // 输入法可能先发 insertCompositionText，再更新 marked text。期间锚点不能漂移。
    const beforeIme = await read()
    await activate(0, 1)
    const imeAnchor = ta.getBoundingClientRect()
    const imeFont = ta.style.font
    const anchorValue = ta.value
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ta.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, data: 'xiu', bubbles: true }))
    ck(document.querySelector('.md-ime-preedit')?.textContent === 'xiu', 'IME input before compositionupdate')
    for (const data of ['xiu', "xiu'f", "xiu'fu"]) {
      ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }))
      const r = ta.getBoundingClientRect()
      ck(r.left === imeAnchor.left && r.top === imeAnchor.top, 'WebKit marked text anchor ' + data)
    }
    proxy.setValue('不可在候选期间回写', 0)
    ck(ta.value === anchorValue && ta.selectionStart === 1 && ta.selectionEnd === 1, 'marked text keeps proxy selection and value')
    ck(ta.style.font === imeFont, 'marked text keeps proxy typography')
    ck((await read()) === beforeIme, 'uncommitted pinyin not written')
    ta.setRangeText('修复', 1, 1, 'end')
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '修复' }))
    ta.dispatchEvent(new CompositionEvent('compositionend', { data: '修复', bubbles: true }))
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '修复' }))
    await editorState.lastEdit
    ck((await read()) === beforeIme.replace('春', '春修复') && ta.selectionStart === 3, 'multi-syllable commit once')
    await doUndo()
    ck((await read()) === beforeIme, 'multi-syllable undo one commit')
    // 跨越未挂载的段落，检查局部 HTML 补丁后的 UTF-16 偏移、光标和撤销链。
    const longText = ['春😀江', ...Array.from({ length: 750 }, (_, i) => '正文第' + i + '段'), '末段😀完'].join('\n\n')
    await reset(longText)
    await activate(0, 3)
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ta.setRangeText('雨后', 3, 3, 'end')
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '雨后' }))
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '雨后' }))
    await editorState.lastEdit
    const firstChanged = longText.replace('春😀江', '春😀雨后江')
    ck((await read()) === firstChanged && ta.selectionStart === 5, 'long IME caret after emoji')
    await activate(751, 4)
    type('终')
    await editorState.lastEdit
    const bothChanged = firstChanged.replace('末段😀完', '末段😀终完')
    ck((await read()) === bothChanged, 'long distant edit after IME')
    await doUndo()
    ck((await read()) === firstChanged, 'long distant undo')
    await doUndo()
    ck((await read()) === longText, 'long IME undo')
    await doRedo()
    await doRedo()
    ck((await read()) === bothChanged, 'long IME and distant redo')
    await reset('中文输入')
    await activate(0, 3)
    selection.spanSel = { aBlock: 0, aRaw: 1, fBlock: 0, fRaw: 3 }
    key('Enter')
    await editorState.lastEdit
    ck((await read()) === '中\n\n入', 'selection Enter', await read())
    await doUndo()
    ck((await read()) === '中文输入', 'selection Enter undo', await read())
    await reset('甲段\n\n😀下一段')
    await activate(0, 2)
    key('ArrowRight', { shiftKey: true })
    await navTail
    ck(selection.spanSel?.fRaw === 2, 'shift emoji', selection.spanSel)
    await reset('春江潮水连海平\n\n明月')
    const row = editorState.v.nodeAt(0).querySelector('p')
    const r = document.createRange()
    r.selectNodeContents(row)
    const box = r.getBoundingClientRect()
    const mouse = (type, fraction, detail = 1) =>
      row.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: box.left + box.width * fraction,
          clientY: box.top + box.height / 2,
          buttons: type === 'mouseup' ? 0 : 1,
          detail,
        }),
      )
    mouse('mousedown', 0.01)
    mouse('mouseup', 4 / 7)
    await wait(120)
    ck(!toolsBar.hidden && dragPlain === '春江潮水', 'quick mouse drag', dragPlain)
    toolsBar.querySelector('[data-action=bold]').click()
    await editorState.lastEdit
    ck((await read()).startsWith('**春江潮水**连海平'), 'drag bold', await read())
    await doUndo()
    await doRedo()
    ck((await read()).startsWith('**春江潮水**连海平'), 'format redo', await read())
    await doUndo()
    await activate()
    const active = editorState.v.nodeAt(0).querySelector('p')
    for (const name of ['mousedown', 'mouseup'])
      active.dispatchEvent(
        new MouseEvent(name, {
          bubbles: true,
          cancelable: true,
          clientX: box.left + 6,
          clientY: box.top + box.height / 2,
          detail: 3,
        }),
      )
    await wait(120)
    ck(dragPlain === '春江潮水连海平', 'triple click paragraph', dragPlain)
    await newDoc()
    await wait(120)
    ck(
      !selection.spanSel && !statusState.selectionChars && !document.querySelector('#selection-live')?.textContent,
      'tab selection reset',
    )
    ck(caretEl.getBoundingClientRect().height > 0 && document.activeElement === ta, 'empty tab caret')
    const draftCheckKey = 'untitled-uiReview'
    await invoke('write_draft', { tab: tid(), key: draftCheckKey, path: '', title: '丢弃验证' })
    await fillWelcomeRecent()
    const discard = () => document.querySelector('#welcome-recent .welcome-recent-del[aria-label*="丢弃验证"]')
    discard()?.click()
    ck(document.activeElement?.textContent === '取消', 'draft removal defaults to cancel')
    escapePanel()
    await wait(60)
    ck(!!discard() && !!(await invoke('read_draft', { key: draftCheckKey })) && !modalLayerOpen(), 'escape preserves draft')
    discard()?.click()
    document.querySelector('.modal-back .modal-actions button:last-child')?.click()
    for (let i = 0; i < 40 && discard(); i++) await wait(25)
    ck(!discard() && !(await invoke('read_draft', { key: draftCheckKey })), 'confirmed removal retires draft')
    const discardedDraft = (await invoke('trash_list')).find(e => e.is_draft && e.name === '丢弃验证')
    ck(!!discardedDraft && !discardedDraft.original_path, 'removed draft did not move any user file')
    ck((await invoke('trash_restore', { id: discardedDraft.id })) === '', 'draft restore never returns a disk file')
    const detached = (await invoke('list_untitled_drafts')).find(d => d.key === 'untitled-restored-' + discardedDraft.id)
    ck(!!detached && !detached.path && detached.title === '丢弃验证', 'recovery is a separate untitled draft')
    await invoke('trash_draft', { entry: detached })
    trashPanel.get().show()
    const purge = await until('#trash-panel .trash-actions .ghost')
    purge.click()
    const purgeConfirm = await until('.modal-back .confirm-action')
    const bounds = purgeConfirm.getBoundingClientRect()
    ck(document.elementFromPoint(bounds.left + 4, bounds.top + 4) === purgeConfirm, 'trash confirmation above trash panel')
    escapePanel()
    await wait(30)
    ck(trashPanel.visible && !purge.disabled && (await invoke('trash_list')).some(e => e.name === '丢弃验证'), 'cancel preserves trash entry')
    purge.click()
    document.querySelector('.modal-back .confirm-action').click()
    await until('#trash-panel .trash-empty')
    ck(!(await invoke('trash_list')).length, 'permanent deletion refreshes trash')
    trashPanel.get().close()
    await fillWelcomeRecent()
    await closeTab(tid())
    await gotoTab(tab)
    await reset('文档')
    await setViewMode('source')
    srcMode.setSelectionRange(2, 2)
    srcMode.setRangeText('甲', 2, 2, 'end')
    srcMode.dispatchEvent(new InputEvent('input', { bubbles: true, data: '甲' }))
    await editorState.lastEdit
    const sourceKey = (shiftKey) =>
      srcMode.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, metaKey: true, shiftKey, key: 'z' }),
      )
    sourceKey(false)
    await editorState.lastEdit
    ck((await read()) === '文档' && srcMode.value === '文档', 'source undo')
    sourceKey(true)
    await editorState.lastEdit
    ck((await read()) === '文档甲' && srcMode.value === '文档甲', 'source redo')
    // 输入法延迟提交，组字期间不能写入拼音，后到的确认要独立于下一键撤销。
    srcMode.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    srcMode.value = '文档甲wei'
    srcMode.dispatchEvent(new InputEvent('input', { data: 'wei', inputType: 'insertCompositionText', isComposing: true }))
    await editorState.lastEdit
    ck((await read()) === '文档甲', 'source preedit stays local')
    srcMode.value = '文档甲'
    srcMode.dispatchEvent(new CompositionEvent('compositionend', { data: '微', bubbles: true }))
    await editorState.lastEdit
    srcMode.value = '文档甲微'
    const late = new InputEvent('input', { data: '微', inputType: 'insertFromComposition', isComposing: true })
    if (!late.inputType) Object.defineProperty(late, 'inputType', { value: 'insertFromComposition' })
    srcMode.dispatchEvent(late)
    await editorState.lastEdit
    ck((await read()) === '文档甲微', 'source late IME confirmation')
    srcMode.value += 'A'
    srcMode.dispatchEvent(new InputEvent('input', { data: 'A', inputType: 'insertText' }))
    await editorState.lastEdit
    sourceKey(false)
    await editorState.lastEdit
    ck((await read()) === '文档甲微' && srcMode.value === '文档甲微', 'source late IME undo ASCII')
    sourceKey(false)
    await editorState.lastEdit
    ck((await read()) === '文档甲' && srcMode.value === '文档甲', 'source late IME undo confirmed word')
    await setViewMode('wysiwyg')
    const lines = '- 甲\n- 乙\n- 丙\n末'
    const indented = '  - 甲\n  - 乙\n  - 丙\n末'
    await reset(lines)
    await setViewMode('source')
    srcMode.setSelectionRange(0, lines.length - 1, 'backward')
    const tabKey = shiftKey => srcMode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }))
    tabKey(false)
    await editorState.lastEdit
    ck((await read()) === indented && srcMode.selectionDirection === 'backward' && srcMode.selectionEnd === indented.length - 1, 'source indent reverse selection', srcMode.value)
    sourceKey(false)
    await editorState.lastEdit
    ck((await read()) === lines, 'source indent single undo')
    sourceKey(true)
    await editorState.lastEdit
    ck((await read()) === indented, 'source indent redo')
    srcMode.setSelectionRange(0, indented.length - 1)
    tabKey(true)
    await editorState.lastEdit
    ck((await read()) === lines, 'source outdent selection')
    await setViewMode('wysiwyg')
    await reset('快速选择 Markdown 内容')
    const line = editorState.v.nodeAt(0).querySelector('p')
    const word = document.createRange()
    word.setStart(line.firstChild, 5)
    word.setEnd(line.firstChild, 13)
    const rect = word.getBoundingClientRect()
    for (const name of ['mousedown', 'mouseup'])
      line.dispatchEvent(
        new MouseEvent(name, {
          bubbles: true,
          cancelable: true,
          detail: 2,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      )
    await wait(100)
    ck(dragPlain === 'Markdown', 'double click word', dragPlain)
    await reset('春江潮水')
    await activate(0, 2)
    key('Enter')
    await editorState.lastEdit
    key('Backspace')
    await editorState.lastEdit
    ck((await read()) === '春江潮水', 'backspace merges split paragraphs', await read())
    {
      // 同一轮按键之间故意不等 IPC。既查 Rust 原文，也查下一键实际使用的代理框与光标。
      const checkJoin = async (label, expected, at) => {
        await editorState.lastEdit
        const text = await read()
        const first = expected.split(/\r?\n\r?\n/)[0]
        ck(text === expected && editorState.activeBlock === 0 && ta.value === first &&
          ta.selectionStart === at && ta.selectionEnd === at && !selection.spanSel, label,
          { text, block: editorState.activeBlock, value: ta.value, start: ta.selectionStart, end: ta.selectionEnd })
      }
      const left = '中A👩🏽‍💻', right = 'e\u0301乙', tail = '\r\n\r\n第三段'
      const original = left + '\r\n\r\n' + right + tail
      for (const name of ['Delete', 'Backspace']) {
        const back = name === 'Backspace'
        await reset(original)
        await activate(back ? 1 : 0, back ? 0 : left.length)
        key(name)
        key(name)
        const result = (back ? '中A' + right : left + '乙') + tail
        const at = back ? 2 : left.length
        await checkJoin(name + ' twice joins then deletes one grapheme', result, at)
        await doUndo()
        ck((await read()) === left + right + tail, name + ' undo only the adjacent grapheme', await read())
        await doUndo()
        ck((await read()) === original, name + ' undo restores CRLF separator', await read())
        await doRedo()
        await doRedo()
        await checkJoin(name + ' redo preserves third paragraph', result, at)
      }
      await reset('甲\n\n乙\n\n尾段')
      await activate(1, 0)
      key('Backspace')
      type('X')
      type('Y')
      await checkJoin('type immediately after paragraph join', '甲XY乙\n\n尾段', 3)
      await doUndo()
      await checkJoin('undo typed burst keeps paragraph join', '甲乙\n\n尾段', 1)
      key('z', { metaKey: true })
      type('新')
      await editorState.lastEdit
      ck((await read()) === '甲\n\n新乙\n\n尾段' && editorState.activeBlock === 1 && ta.selectionStart === 1,
        'type at restored paragraph after queued undo', await read())
      await reset('甲A\n\n中间\n\nB乙')
      await activate(0, 1)
      selection.spanSel = { aBlock: 2, aRaw: 1, fBlock: 0, fRaw: 1 }
      type('🇨🇳')
      type('X')
      await checkJoin('reverse range input without keydown and next key', '甲🇨🇳X乙', '甲🇨🇳X'.length)
      await doUndo()
      await doUndo()
      ck((await read()) === '甲A\n\n中间\n\nB乙', 'undo reverse range replacement', await read())
      await reset('甲A\n\n🇨🇳乙')
      await activate(0, 2)
      key('ArrowRight', { shiftKey: true })
      await navTail
      ck(selection.spanSel?.fRaw === '🇨🇳'.length, 'extend over flag as one grapheme', selection.spanSel)
      key('ArrowLeft', { shiftKey: true })
      await navTail
      await checkJoin('reverse shift returns to visible anchor', '甲A\n\n🇨🇳乙', 2)
      for (const confirm of [false, true]) {
        await reset('前😀\n\n乙\n\n尾')
        await activate(1, 0)
        key('Backspace')
        ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        ta.setRangeText('xin', 0, 0, 'end')
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'xin' }))
        await editorState.lastEdit
        ck(ta.value === 'xin乙' && (await read()) === '前😀乙\n\n尾', 'join preserves marked text', ta.value)
        if (confirm) ta.setRangeText('新', 0, 3, 'end')
        ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: confirm ? '新' : '' }))
        await checkJoin(confirm ? 'commit after join' : 'cancel after join',
          confirm ? '前😀新乙\n\n尾' : '前😀乙\n\n尾', confirm ? 4 : 3)
      }
    }
    await reset('中文正文')
    await activate(0, 3)
    selection.spanSel = { aBlock: 0, aRaw: 1, fBlock: 0, fRaw: 3 }
    key('Enter', { shiftKey: true })
    await editorState.lastEdit
    ck((await read()) === '中\\\n文', 'selection shift Enter', await read())
    if (configState.prefs.showSidebar) toggleSidebar()
    await wait(80)
    ck(document.querySelector('#tabs').getBoundingClientRect().left >= 84, 'macOS traffic light clearance')
    await openSettings('export')
    await wait(100)
    const exportRows = [...document.querySelectorAll('.settings-category[data-category=export] .settings-row')]
    ck(
      exportRows.length === 3 &&
        exportRows.every(
          (el) =>
            el.firstChild.getBoundingClientRect().right < el.lastChild.getBoundingClientRect().left &&
            el.scrollWidth <= el.clientWidth + 1,
        ),
      'export settings geometry',
    )
    settingsPanel.get().requestClose()
    await wait(80)
    toggleZenMode(true)
    documentAlert(t, 'save', '测试保存失败', async () => {}, async () => {})
    await wait(80)
    const alert = document.querySelector('#document-alerts [role=alert]')
    ck(alert?.getBoundingClientRect().height > 0 && alert.innerText.includes('重试') &&
      alert.innerText.includes('另存为') && alert.getBoundingClientRect().bottom <= innerHeight, 'zen save alert visible')
    clearDocumentAlert(t, 'save')
    toggleZenMode(false)
    const sandbox = document.createElement('div')
    sandbox.style.cssText = 'position:absolute;left:-10000px;width:600px;'
    for (const diagram of diagrams) {
      const code = document.createElement('code')
      code.className = 'language-mermaid'
      code.textContent = diagram.text.split('\n').slice(1, -1).join('\n')
      sandbox.append(code)
    }
    document.body.appendChild(sandbox)
    await renderDiagrams(sandbox)
    ck(
      sandbox.querySelectorAll('.md-mermaid svg').length >= 9 && !sandbox.querySelector('.md-mermaid-error'),
      'render all diagram templates',
      sandbox.querySelector('.md-mermaid-error')?.innerText,
    )
    sandbox.remove()
    await reset(seed.slice(0, seed.lastIndexOf('\n\n')))
    if (!(await saveTab(t, false))) throw Error('save before tail click failed')
    await clickEnd()
    ck(!t.dirty && editorState.atDocumentEnd, 'clean document end click does not dirty the file')
    type('最后段')
    await editorState.lastEdit
    if (cur() !== t || t.path !== testDocument) throw Error('test document changed')
    if (!(await saveTab(t, false))) throw Error('save failed')
    await closeTab(tab)
    await reopenClosedTab()
    ck(cur()?.path === testDocument,'reopen closed tab reads saved file')
    if (cur()?.path !== testDocument) await openDoc(t.path, true)
    ck((await invoke('get_document_text', { tab: tid() })) === seed, 'save close reopen')
    await invoke('debug_grant_path', { path: pagedDocument })
    const opened = await openDoc(pagedDocument, true)
    const bigTab = tid()
    const pageSource = index => invoke('get_block_source', {tab: bigTab, index})
    const pageEdit = async (index, offset, data) => {
      await editorState.v.scrollToBlock(index)
      const original = await pageSource(index)
      await activateBlock(index, original, offset)
      if (editorState.activeBlock !== index || ta.value !== original) throw Error('distant focus ' + JSON.stringify([index, editorState.activeBlock, ta.value.slice(0,20), original, editorState.v.metaCount(), editorState.v.viewportBlock(), !!editorState.v.nodeAt(index)]))
      ta.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}))
      ta.setRangeText(data, offset, offset, 'end')
      ta.dispatchEvent(new CompositionEvent('compositionend', {data, bubbles:true}))
      ta.dispatchEvent(new InputEvent('input', {data, bubbles:true}))
      await editorState.lastEdit
    }
    ck(opened.blocks.length === 12002 && opened.byte_len > 8*1024*1024, 'paged index expanded')
    await pageEdit(0, 3, '雨后')
    ck((await pageSource(0)) === '春😀雨后江', 'paged first paragraph IME')
    await pageEdit(12001, 4, '终')
    ck((await pageSource(12001)) === '末段😀终完', 'paged distant IME', [await pageSource(12001), ta.value.slice(0,20), editorState.activeBlock])
    await doUndo()
    ck((await pageSource(12001)) === '末段😀完', 'paged undo')
    await doRedo()
    ck((await pageSource(12001)) === '末段😀终完', 'paged redo')
    if (!(await saveTab(cur(), false))) throw Error('paged save failed')
    await closeTab(bigTab)
    await openDoc(pagedDocument, true)
    ck((await invoke('get_block_source', {tab: tid(), index: 12001})) === '末段😀终完', 'paged reopen')
    // 多标签跨页切换后逐次核对 Rust 正文，尤其检查取消组字没有清空重做。
    const longId = tid()
    const shortId = tabs.find(x => x.path === testDocument)?.id
    if (!shortId) throw Error('short tab missing')
    const readBlock = (tab, index) => invoke('get_block_source', { tab, index })
    for (let turn = 0; turn < 30; turn++) {
      await gotoTab(shortId)
      await gotoTab(longId)
      const index = turn % 2 ? 12001 : 0
      const before = await readBlock(longId, index)
      await editorState.v.scrollToBlock(index)
      await activateBlock(index, before, before.length)
      if (editorState.activeBlock !== index || ta.value !== before) {
        throw Error('tab focus mismatch ' + JSON.stringify([turn, index, editorState.activeBlock,
          editorState.v.viewportBlock(), !!editorState.v.nodeAt(index), ta.value.slice(0, 20)]))
      }
      ta.dispatchEvent(new CompositionEvent('compositionstart'))
      ta.setRangeText('写作', before.length, before.length, 'end')
      ta.dispatchEvent(new CompositionEvent('compositionend', { data: '写作' }))
      await editorState.lastEdit
      if (await readBlock(longId, index) !== before + '写作') {
        throw Error('tab input mismatch ' + JSON.stringify([turn, index, editorState.activeBlock, ta.value.slice(0,20)]))
      }
      await doUndo()
      if (await readBlock(longId, index) !== before) throw Error('tab undo mismatch ' + turn)
      ta.dispatchEvent(new CompositionEvent('compositionstart'))
      ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'ni' }))
      ta.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
      await editorState.lastEdit
      await doRedo()
      if (await readBlock(longId, index) !== before + '写作') throw Error('cancel lost redo ' + JSON.stringify([turn, before, await readBlock(longId, index),editorState.activeBlock, ta.value.slice(0,20)]))
      await doUndo()
    }
    ck((await readBlock(longId, 0)) === '春😀雨后江' && (await readBlock(longId, 12001)) === '末段😀终完',
      '30 tab cycles, distant IME, cancel and replay')
    ck((await invoke('get_document_text', {tab: shortId})) === seed, 'inactive document unchanged')
    const current = await invoke('load_settings')
    const recent = [testDocument, testDocument + '.B']
    await invoke('save_settings', { settings: { ...current, recent, recent_hidden: true } })
    const hidden = await invoke('load_settings')
    const blocked = await invoke('claim_recent', { index: 0 }).catch(() => null)
    ck(hidden.recent_hidden && hidden.recent.length === 2 && !blocked, 'native hidden recent A and B')
    await invoke('save_settings', { settings: { ...hidden, recent: [], recent_hidden: false } })
    ck(!(await invoke('load_settings')).recent.length, 'native clear recent persisted')
  } catch (e) {
    results.push('FAIL ' + String(e) + ' ' + e.stack)
  }
  await send(results.join('\n'))
}
