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
import { openNavigator, commandPalette } from '/src/app/palette.ts'
import { showCard, phonePreview } from '/src/export/preview.ts'
import { applySlashCommand } from '/src/editor/completion.ts'
import { diagrams } from '/src/writing.ts'
import { modalLayerOpen } from '/src/editor/focus.ts'
import { newDoc, openDoc } from '/src/documents/open.ts'
import { toggleZenMode } from '/src/editor/modes.ts'
import { statusState, documentAlert, clearDocumentAlert } from '/src/app/status.ts'
import { closeTab, gotoTab } from '/src/documents/tabs.ts'
import { configState } from '/src/settings/preferences.ts'
import { toggleSidebar } from '/src/app/sidebar.ts'
import { openSettings, settingsPanel } from '/src/settings/controller.ts'
import { renderDiagrams } from '/src/render-diagram.ts'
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
  try {
    while (!welcomeState.shellReady || !cur()?.path) await wait(100)
    await wait(400)
    const t = cur(),
      tab = t.id
    if (t.path !== testDocument) throw Error('bad path')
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
    await reset()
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
    await tidyDocument()
    ck((await read()) === seed.replace('中文ABC,测试中文', '中文 ABC，测试中文'), 'tidy', await read())
    await doUndo()
    ck((await read()) === seed, 'tidy undo', await read())
    await openNavigator()
    ck(
      commandPalette.visible && commandPalette.el.querySelectorAll('.command-row').length >= 4,
      'jump no headings',
      commandPalette.el.innerText,
    )
    commandPalette.close()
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
    ck(commandPalette.el.querySelectorAll('.command-row').length === 2, 'headings only', commandPalette.el.innerText)
    commandPalette.el.querySelectorAll('.command-row')[1]?.click()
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
    proxy.ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    for (const data of ['s', 'so', 'sou', 'soug', 'sougou']) {
      proxy.ta.dispatchEvent(new CompositionEvent('compositionupdate', { data, bubbles: true }))
      await wait(45)
    }
    ck((await read()) === chartSource, 'preedit near diagram leaves source untouched')
    proxy.ta.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true }))
    const chartReady = () => !!editorState.v.nodeAt(1)?.querySelector('.md-mermaid svg')
    for (let i = 0; i < 100 && !chartReady(); i++) await wait(50)
    ck(chartReady() && (await read()) === chartSource, 'diagram renders after preedit with source intact')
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
    settingsPanel.requestClose()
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
    await reset()
    if (cur() !== t || t.path !== testDocument) throw Error('test document changed')
    if (!(await saveTab(t, false))) throw Error('save failed')
    await closeTab(tab)
    await openDoc(t.path, true)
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
