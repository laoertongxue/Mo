import { caretEl, scroller, spacer } from '/src/app/dom.ts'
import { cur } from '/src/documents/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { editorState } from '/src/editor/session.ts'
import { openSettings, settingsPanel } from '/src/settings/controller.ts'
import { applyReading, readingDefaults } from '/src/settings/reading.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const menu = await until('#more-menu')
  const trigger = await until('#icon-more')
  const buttons = [...menu.querySelectorAll('button[data-width]')]
  const option = name => buttons.find(b => b.dataset.width === name)
  const v = editorState.v
  const original = {
    text: await read(), reading: cur().reading, saved: localStorage.getItem('md-reading-views'),
    width: document.documentElement.dataset.pageWidth, stored: sessionStorage.getItem('mo-page-width'),
    focus: document.activeElement, top: scroller.scrollTop, maxWidth: scroller.style.maxWidth,
    block: editorState.activeBlock, pos: editorState.caretRaw, menuTop: menu.scrollTop, open: !menu.hidden,
    selection: [proxy.ta.selectionStart, proxy.ta.selectionEnd, proxy.ta.selectionDirection],
  }
  const choose = name => option(name).click()
  const near = (a, b) => Math.abs(a - b) <= 1
  const paragraph = index => v.nodeAt(index).querySelector('p')
  const measure = index => paragraph(index).getBoundingClientRect().width
  const expected = width => Math.min(width, spacer.clientWidth - 44 - 32)
  try {
    if (menu.hidden) trigger.click()
    choose('default')
    document.body.click()
    const sample = '先写目标，再补充验收条件。\n\n第二段：AI Agent 处理 12 个任务。'
    await reset(sample)
    await openSettings('appearance')
    const settings = settingsPanel.get().el
    const presets = [...settings.querySelectorAll('.reading-presets button')]
    for (const [i, size, line, gap, width] of [[0,15,24,12,640], [2,18,34.2,20,744], [1,16,26,8,820]]) {
      presets[i].click()
      await wait(125)
      const style = getComputedStyle(paragraph(0))
      const step = paragraph(1).getBoundingClientRect().top - paragraph(0).getBoundingClientRect().top
      ck(presets[i].getAttribute('aria-pressed') === 'true' && parseFloat(style.fontSize) === size &&
        Math.abs(parseFloat(style.lineHeight) - line) < 0.1 && parseFloat(style.marginBottom) === gap &&
        near(step, line + gap) && near(measure(0), expected(width)) && cur().reading.fontFamily === original.reading.fontFamily,
        'P1-01 ' + presets[i].textContent + ' 正文实测与段落起点', [style.fontSize, style.lineHeight, style.marginBottom, step, measure(0)])
    }
    ck(settings.querySelector('.reading-font-seg button[aria-pressed="true"]')?.textContent === '标准' &&
      settings.querySelector('select[aria-label="行距"]').value === '1.625' && await read() === sample,
      'P1-01 日常控件与原文一致')
    settingsPanel.get().requestClose()
    await wait(120)
    ck(JSON.stringify(cur().reading) === JSON.stringify(original.reading) &&
      localStorage.getItem('md-reading-views') === original.saved, 'P1-01 取消后恢复文稿排版和已存设置')

    const rows = Array.from({ length: 36 }, (_, i) => '第' + i + '段' + '春天的河岸'.repeat(60))
    const index = 12, pos = 190
    const text = rows.join('\n\n')
    await reset(text)
    applyReading(readingDefaults())
    await wait(120)
    await activate(index, pos)
    await v.scrollTo(Math.max(0, v.blockFrame(index).top - 90))
    await wait(70)
    const y = caretEl.getBoundingClientRect().top
    const pane = scroller.getBoundingClientRect()
    ck(y >= pane.top && y < pane.bottom, 'P1-02 长文插入点可见', y)
    trigger.click()
    const previews = buttons.map(b => b.querySelector('.page-width-preview'))
    const lengths = previews.map(el => parseFloat(getComputedStyle(el, '::before').width))
    ck(previews.length === 3 && previews.every(el => el.offsetHeight > 0) &&
      lengths[0] < lengths[1] && lengths[1] < lengths[2], 'P1-02 三张页宽示意图依次加宽', lengths)
    for (const [name, width] of [['wide',1020], ['full',Infinity], ['default',820]]) {
      const button = option(name)
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(down)
      button.click()
      await v.whenSettled()
      await wait(70)
      const caret = caretEl.getBoundingClientRect()
      const proxyBox = proxy.ta.getBoundingClientRect()
      ck(!menu.hidden && trigger.getAttribute('aria-expanded') === 'true' &&
        buttons.every(b => b.getAttribute('aria-checked') === String(b === button)) &&
        sessionStorage.getItem('mo-page-width') === name && near(measure(index), expected(width)),
        'P1-02 连续预览与窗口记忆 ' + name, [measure(index), expected(width), menu.hidden])
      ck(down.defaultPrevented && document.activeElement === proxy.ta && editorState.activeBlock === index &&
        editorState.caretRaw === pos && near(caret.top, y) && caret.height > 0 &&
        near(caret.left, proxyBox.left) && near(caret.top, proxyBox.top),
        'P1-02 光标、视口和输入位置稳定 ' + name, [y, caret.top, caret.left, proxyBox.top, proxyBox.left])
    }
    choose('full')
    scroller.style.maxWidth = '720px'
    await wait(120)
    ck(near(measure(index), expected(Infinity)) && v.blockFrame(index).height === v.nodeAt(index).offsetHeight,
      'P1-02 全宽随窄窗重新折行', [measure(index), spacer.clientWidth])
    scroller.style.maxWidth = original.maxWidth
    await wait(120)
    document.body.click()
    ck(menu.hidden && trigger.getAttribute('aria-expanded') === 'false' && await read() === text &&
      localStorage.getItem('md-reading-views') === original.saved, 'P1-02 点外关闭，预览不写入文稿或阅读偏好')
    trigger.click()
    ck(option('full').getAttribute('aria-checked') === 'true', 'P1-02 再次打开保留档位')
    document.body.click()
    type('补')
    await editorState.lastEdit
    rows[index] = rows[index].slice(0, pos) + '补' + rows[index].slice(pos)
    ck(await read() === rows.join('\n\n'), 'P1-02 原插入点直接续写')
  } finally {
    if (settingsPanel.visible) settingsPanel.get().requestClose()
    scroller.style.maxWidth = original.maxWidth
    if (menu.hidden) trigger.click()
    choose(original.width)
    menu.scrollTop = original.menuTop
    if (!original.open) document.body.click()
    if (original.stored === null) sessionStorage.removeItem('mo-page-width')
    else sessionStorage.setItem('mo-page-width', original.stored)
    applyReading(original.reading, false)
    await reset(original.text)
    if (original.block >= 0 && original.block < v.metaCount()) {
      await activate(original.block, original.pos)
      proxy.ta.setSelectionRange(...original.selection)
    }
    await v.scrollTo(original.top)
    if (original.focus?.isConnected) original.focus.focus({ preventScroll: true })
  }
}
