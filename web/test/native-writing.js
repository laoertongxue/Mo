import { connectActions, requireActions } from '/src/app/connect.ts'
import * as actions from '/src/editor/actions.ts'
import { selection, editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { welcomeState } from '/src/app/welcome.ts'
import { cur, tid } from '/src/documents/session.ts'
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

export async function runWritingTests(testDocument) {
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
