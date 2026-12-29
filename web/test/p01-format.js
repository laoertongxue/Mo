import { editorState, selection } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { drawSpan } from '/src/editor/selection.ts'
import { toolsBar, refreshSelectionTools } from '/src/editor/selection-tools.ts'
import { doUndo } from '/src/editor/history.ts'
import { setViewMode } from '/src/editor/source.ts'
import { overlay, scroller, srcMode } from '/src/app/dom.ts'
import { configState } from '/src/settings/preferences.ts'
import { openSettings, settingsPanel } from '/src/settings/controller.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const ta = proxy.ta
  const before = {
    text: await read(), view: editorState.viewMode, index: editorState.activeBlock, pos: editorState.caretRaw,
    span: selection.spanSel, range: [ta.selectionStart, ta.selectionEnd, ta.selectionDirection],
    source: [srcMode.selectionStart, srcMode.selectionEnd, srcMode.selectionDirection],
    reveal: configState.prefs.revealInlineMarks, top: scroller.scrollTop, focus: document.activeElement,
  }
  const button = id => toolsBar.querySelector('[data-action="' + id + '"]')
  const block = () => editorState.v.nodeAt(editorState.activeBlock)
  const marks = () => block()?.querySelector('.md-inline-reveal,.md-mark')
  async function select(start, end, last = 0) {
    selection.spanSel = { aBlock: last, aRaw: end, fBlock: 0, fRaw: start }
    await drawSpan()
    await wait(35)
    refreshSelectionTools(true)
  }
  async function click(id) {
    const b = button(id)
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, buttons: 1 })
    b.dispatchEvent(event)
    ck(!toolsBar.hidden && !b.hidden && !b.disabled && b.offsetWidth > 0 && event.defaultPrevented &&
      document.activeElement === ta, 'P1-04 可点击且保留编辑焦点 ' + id, [toolsBar.hidden, b.hidden, b.disabled])
    b.click()
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(40)
  }
  async function expectText(expected, label) {
    const text = await read()
    ck(text === expected && document.activeElement === ta, label, [text, document.activeElement?.className])
  }
  try {
    await setViewMode('wysiwyg')
    ck(before.reveal === (localStorage.getItem('md-reveal-inline-marks') === '1'), 'P1-05 高级标记仅按显式偏好开启')
    configState.prefs.revealInlineMarks = false
    const sample = '先写目标，再补充验收条件。'
    await reset(sample)
    await select(0, 4)
    const anchor = overlay.querySelector('.md-sel').getBoundingClientRect()
    const pos = toolsBar.getBoundingClientRect(), host = scroller.getBoundingClientRect()
    const gap = Math.max(anchor.top - pos.bottom, pos.top - anchor.bottom)
    ck(gap >= 0 && gap <= 10 && pos.left >= host.left && pos.right <= host.right &&
      pos.top >= host.top && pos.bottom <= host.bottom, 'P1-04 浮条贴近且不遮选区', [pos, anchor, host])
    ck([...toolsBar.querySelectorAll('button:not([hidden])')].every(b => b.offsetTop === button('bold').offsetTop),
      'P1-04 常用格式同排')
    await click('bold')
    const bold = '**先写目标**，再补充验收条件。'
    await expectText(bold, 'P1-04 反向选区加粗')
    await activate(0, bold.length)
    const strong = block().querySelector('strong')
    const box = strong.getBoundingClientRect()
    for (const name of ['mousedown', 'mouseup']) strong.dispatchEvent(new MouseEvent(name, {
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, detail: 1,
      buttons: name === 'mousedown' ? 1 : 0, bubbles: true, cancelable: true,
    }))
    await wait(70)
    ck(!marks() && strong.textContent === '先写目标' && ta.selectionStart === 4 &&
      Math.abs(strong.getBoundingClientRect().width - box.width) < 1, 'P1-05 点入粗体不露星号且字宽不变', ta.selectionStart)
    type('好')
    await editorState.lastEdit
    await expectText('**先写好目标**，再补充验收条件。', 'P1-05 粗体内续写位置正确')
    await doUndo()
    await activate(0, 4)
    await openSettings()
    const panel = settingsPanel.get()
    const previous = panel.el.querySelector('.settings-nav-item.active')
    panel.el.querySelector('.settings-nav-item[data-category="editor"]').click()
    const toggle = panel.el.querySelector('[aria-label="光标进入时显示 Markdown 标记（高级）"]')
    ck(toggle.getAttribute('aria-checked') === 'false', 'P1-05 编辑器设置默认关闭')
    toggle.click()
    await wait(60)
    ck(!!marks() && block().textContent.includes('**先写目标**'), 'P1-05 高级开关即时显示标记')
    previous?.click()
    panel.requestClose()
    await wait(60)
    ck(!marks() && !configState.prefs.revealInlineMarks, 'P1-05 取消设置即时恢复')
    await setViewMode('source')
    ck(srcMode.value === bold && toolsBar.hidden, 'P1-05 源码保留完整标记', srcMode.value)
    await setViewMode('split')
    await activate(0, 4)
    ck(srcMode.value === bold && !marks() && !!block().querySelector('strong'), 'P1-05 分栏左侧源码、右侧稳定样式')
    await setViewMode('wysiwyg')

    for (const [cmd, target, tag] of [
      ['italic', '*目标*', 'em'], ['strike', '~~目标~~', 'del'], ['inline-code', '`目标`', 'code'],
      ['highlight', '==目标==', 'mark'],
    ]) {
      await reset('目标')
      await select(0, 2)
      await click(cmd)
      await expectText(target, 'P1-04 ' + cmd + ' 写回')
      const at = target.indexOf('目标')
      await activate(0, at + 1)
      ck(!marks() && block().querySelector(tag)?.textContent === '目标', 'P1-05 点入样式保持渲染 ' + cmd)
      await select(at, at + 2)
      await click('clear-format')
      await expectText('目标', 'P1-04 清除 ' + cmd)
      await doUndo()
      await expectText(target, 'P1-04 一步撤销清除 ' + cmd)
    }
    await reset('目标')
    await select(0, 2)
    await click('link')
    await expectText('[目标]()', 'P1-04 链接占位')
    type('https://example.org')
    await editorState.lastEdit
    await expectText('[目标](https://example.org)', 'P1-04 链接地址输入')
    await activate(0, 2)
    ck(!marks() && block().querySelector('a')?.textContent === '目标', 'P1-05 链接文字不展开地址')
    await select(1, 3)
    await click('card')
    const canvas = await until('.writing-preview[open] canvas')
    ck(canvas.width > 0, 'P1-04 摘录卡预览')
    canvas.closest('dialog').close()
    await wait(30)

    for (const [cmd, source, result, selector] of [
      ['h2', '写目标', '## 写目标', 'h2'], ['p', '## 写目标', '写目标', 'p'],
      ['ul', '写目标', '- 写目标', 'ul'], ['ol', '- 写目标', '1. 写目标', 'ol'],
      ['quote', '1. 写目标', '> 写目标', 'blockquote'],
    ]) {
      await reset(source + '\n\n下一段')
      await select(source.indexOf('目标'), source.length)
      await click('block')
      await click(cmd)
      await expectText(result + '\n\n下一段', 'P1-04 块转换 ' + cmd)
      ck(!!block().querySelector(selector) && ta.value.slice(ta.selectionStart, ta.selectionEnd) === '目标',
        'P1-04 转换后保留局部选区 ' + cmd, [ta.value, ta.selectionStart, ta.selectionEnd])
      await doUndo()
      await expectText(source + '\n\n下一段', 'P1-04 一步撤销 ' + cmd)
    }
    await reset('第一段\n\n第二段\n\n第三段')
    await select(1, 2, 1)
    ck(button('link').disabled, 'P1-04 跨段禁用链接')
    await click('block')
    await click('quote')
    await expectText('> 第一段\n\n> 第二段\n\n第三段', 'P1-04 反向跨段转换只改选中块')
    await doUndo()
    await expectText('第一段\n\n第二段\n\n第三段', 'P1-04 跨段只需撤销一次')
  } catch (error) {
    ck(false, 'P1-04/05 原生交互', String(error.stack || error))
  } finally {
    document.querySelector('.writing-preview[open]')?.close()
    if (settingsPanel.visible) settingsPanel.get().requestClose()
    configState.prefs.revealInlineMarks = before.reveal
    await setViewMode('wysiwyg')
    await reset(before.text)
    if (before.index >= 0 && before.index < editorState.v.metaCount()) {
      await activate(before.index, before.pos)
      ta.setSelectionRange(...before.range)
      selection.spanSel = before.span
      await drawSpan()
    }
    await setViewMode(before.view)
    if (before.view !== 'wysiwyg') srcMode.setSelectionRange(...before.source)
    before.focus?.focus({ preventScroll: true })
    scroller.scrollTop = before.top
  }
}
