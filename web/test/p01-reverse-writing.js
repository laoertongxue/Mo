import { saveTab } from '/src/documents/save.ts'
import { cur } from '/src/documents/session.ts'
import { caretEl, scroller } from '/src/app/dom.ts'
import { proxy } from '/src/editor/instance.ts'
import { editorState } from '/src/editor/session.ts'
import { doUndo } from '/src/editor/history.ts'

export async function run({ ck, reset, activate, read, type, wait, until }) {
  const ta = proxy.ta
  const key = (key, options = {}) => ta.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key, bubbles: true, cancelable: true, ...options,
  }))
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(65)
  }
  const down = (el, clientY) => {
    el.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, clientX: el.getBoundingClientRect().left + 32, clientY,
    }))
  }
  await reset('后续事项')
  await activate(0, 4)
  key('Enter')
  await settle()
  ck(!document.querySelector('#statusbar').innerText.includes('已选'), '空段不报告占位选区')
  key('Enter')
  type('分工明天明确')
  await settle()
  const rect = i => editorState.v.nodeAt(i).querySelector('p').getBoundingClientRect()
  const dy = rect(1).top - rect(0).top
  ck(await read() === '后续事项\n\n\n\n分工明天明确' && Math.abs(dy - 68) < 2,
    '连续回车在正文显示一个可编辑的空段', [await read(), dy])
  down(editorState.v.nodeAt(1), rect(1).top - 18)
  type('补一行。')
  await settle()
  ck(await read() === '后续事项\n\n补一行。\n\n分工明天明确', '空段点击后直接输入，不多插入段界', await read())
  await reset('工厂反馈')
  await activate(0, 4)
  key('Enter')
  await settle()
  type('/表格')
  await settle()
  key('Enter')
  await settle()
  const grid = () => Array.from(document.querySelectorAll('#content tr'), tr => Array.from(tr.cells, c => c.textContent.trim()).join('/'))
  const cells = Array.from(document.querySelectorAll('#content th,#content td'))
  const box = cells[0]?.getBoundingClientRect()
  const caret = caretEl.getBoundingClientRect()
  ck(cells.length === 6 && cells.every(c => !c.textContent.trim() && c.offsetHeight >= 38) &&
    cells[0].classList.contains('md-cell') && caret.left > box.left && caret.left < box.right && caret.top >= box.top && caret.top < box.bottom,
    '建表后 2×3 空表左上格高亮与光标一致', [grid(),box,caret])
  for (const s of ['环节','状态','说明','打样','已确认','先核对','复核']) {
    if (s !== '环节') key('Tab')
    for (const ch of s) type(ch)
  }
  await settle()
  ck(JSON.stringify(grid()) === JSON.stringify(['环节/状态/说明','打样/已确认/先核对','复核//']),
    '不等待回包连续填表、跨行并在末格新增行', [grid(), await read()])
  key('Tab')
  type('A')
  key('Tab')
  await settle()
  type('B')
  await settle()
  ck(grid()[2] === '复核/A/B', 'Tab 后停顿，前一格的回包不把光标拨回', grid())
  await wait(200)
  ck(document.querySelector('#status-chars').innerText === '22 字', '表格字数按单元格累计，不含分隔标记', document.querySelector('#status-chars').innerText)
  const before = await read()
  down(scroller, scroller.getBoundingClientRect().bottom - 10)
  type('紧')
  type('跟表格')
  await settle()
  ck(await read() === before+'\n\n紧跟表格', '末格点击文末后无等待连打', await read())
  await reset(before)
  await activate(0, 3)
  down(scroller, scroller.getBoundingClientRect().bottom - 10)
  type('表格下方。')
  key('Enter')
  type('下一段')
  await settle()
  ck(await read() === before + '\n\n表格下方。\n\n下一段', '从表格点文末立即写两段，两段都走正文回车', await read())
  await reset('**首批送检**明天上午')
  await activate(0,6)
  down(scroller, scroller.getBoundingClientRect().bottom - 10)
  type('后续事项')
  await settle()
  ck(await read() === '**首批送检**明天上午\n\n后续事项', '粗体内部点击文末立即输入不破坏格式', await read())
  await doUndo()
  await settle()
  ck(await read() === '**首批送检**明天上午', '点击空白不额外添加撤销帧', await read())
  for (const [at, expected] of [[6, '**首批送检**\n\n明天上午'], [4, '**首批**\n\n**送检**明天上午']]) {
    await reset('**首批送检**明天上午')
    await activate(0, at)
    key('Enter')
    await settle()
    ck(await read() === expected && !document.querySelector('#content').innerText.includes('**'),
      '粗体内回车保持 Markdown 闭合 ' + at, await read())
  }
  await reset('前段\r\n\r\n\r\n\r\n尾段')
  await activate(1,0)
  key('Backspace')
  await settle()
  ck(await read() === '前段\r\n\r\n尾段', '回删一次只删除一个空段，保留 CRLF', await read())
  await doUndo()
  await settle()
  await activate(1,0)
  key('ArrowUp')
  await wait(90)
  type('中间段')
  await settle()
  ck(await read() === '前段\r\n\r\n中间段\r\n\r\n尾段', '向上进入空段补写，保留 CRLF', await read())
  await reset('开始写')
  await activate(0, 3)
  key('Enter')
  await settle()
  type('/表格')
  key('Enter')
  type('姓名')
  key('Tab')
  type('部门')
  await settle()
  ck(grid()[0] === '姓名/部门/' && (await read()).startsWith('开始写\n\n|'), '建表回车之后立即填两格', await read())
  await reset('')
  type('/表格')
  key('Enter')
  type('环节')
  key('Tab')
  type('状态')
  await settle()
  ck(grid()[0] === '环节/状态/', '空稿从斜杠到第二格不停顿', await read())
  await reset('开头')
  await activate(0, 2)
  key('Enter')
  await settle()
  type('/思维导图')
  await settle()
  key('Enter')
  await settle()
  const toggle = await until('#content .diagram-zoom')
  const diagram = toggle.parentElement
  const width = () => diagram.querySelector('svg').getBoundingClientRect().width
  const originalWidth = width()
  toggle.click()
  await wait(90)
  const zoomed = width()
  await saveTab(cur(), false)
  await settle()
  ck(toggle.isConnected && toggle.innerText === '还原' && Math.abs(zoomed / originalWidth - 1.8) < 0.02 &&
    Math.abs(zoomed - width()) < 1, '放大后保存保留同一图形、比例和还原按钮', [originalWidth, zoomed, width()])
  toggle.click()
  await wait(80)
  ck(Math.abs(width() - originalWidth) < 1, '还原恢复初始尺寸', [originalWidth, width()])
  type('继续记录')
  await settle()
  ck((await read()).endsWith('\n\n继续记录'), '放大保存还原后仍可直接续写', await read())
}
