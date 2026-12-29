import { editorState, selection } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { rawToNorm } from '/src/proxy.ts'

export async function run({ ck, reset, activate, read, type, wait }) {
  const ta = proxy.ta
  function key(key, shiftKey = false) {
    const e = new KeyboardEvent('keydown', { key, code: key, shiftKey, bubbles: true, cancelable: true })
    ta.dispatchEvent(e)
    ck(e.defaultPrevented, (shiftKey ? 'Shift+' : '') + key + ' 留在正文')
  }
  async function check(expected, label) {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(45)
    const actual = await read()
    ck(actual === expected, label, { actual, expected })
  }

  const head = '前段😀\r\n\r\n'
  const tail = '\r\n\r\n尾段原样'
  const body = '- 上\r\n- [x] 甲😀\r\n  - 子\r\n- 乙\r\n  - [ ] 孙\r\n- 后'
  const moved = '- 上\r\n  - [x] 甲😀\r\n    - 子\r\n  - 乙\r\n    - [ ] 孙\r\n- 后'
  await reset(head + body + tail)
  await activate(1, body.indexOf('甲'))
  selection.spanSel = { aBlock: 1, aRaw: body.indexOf('乙') + 1, fBlock: 1, fRaw: body.indexOf('甲') }
  key('Tab')
  await check(head + moved + tail, '反向拖选两项，末项下的子树随行，邻段和 CRLF 保留')
  ck(!selection.spanSel && ta.selectionDirection === 'backward' &&
    ta.selectionStart === rawToNorm(moved, moved.indexOf('甲')) &&
    ta.selectionEnd === rawToNorm(moved, moved.indexOf('乙') + 1), '回包后仍反向选中原内容')
  ck(editorState.v.nodeAt(1)?.querySelectorAll('ul ul ul li').length === 2, '实际渲染两条三级子项')
  key('Tab', true)
  await check(head + body + tail, '原选区一次反缩进还原')
  await doUndo()
  await check(head + moved + tail, '一次撤销还原整组选项')
  await doRedo()
  await check(head + body + tail, '重做保留相邻数据')

  const nested = '- 上\n  - 中\n- 甲😀乙\n- 后'
  await reset(nested)
  await activate(0, nested.indexOf('乙'))
  key('Tab')
  key('Tab')
  key('Tab', true)
  type('补')
  await check('- 上\n  - 中\n  - 甲😀补乙\n- 后', '两进一退紧接输入，落在 emoji 后面')
  await doUndo()
  await doUndo()
  await check('- 上\n  - 中\n    - 甲😀乙\n- 后', '撤销输入和反缩进各一步')
  ck(ta.selectionStart === ta.value.indexOf('乙') && ta.selectionEnd === ta.selectionStart,
    '撤销反缩进回到原字符间', [ta.value, ta.selectionStart])
  type('续')
  await check('- 上\n  - 中\n    - 甲😀续乙\n- 后', '撤销后原处续写')

  const task = '9) [X] 父\n   - [x] 子\n     - [ ] 末'
  await reset(task)
  await activate(0, task.length)
  key('Enter')
  key('Enter')
  key('Enter')
  type('下一条')
  await check(task + '\n10) [ ] 下一条', '空任务按层退出，新同级接续编号并重置复选框')
  key('Enter')
  key('Enter')
  type('正文')
  await check(task + '\n10) [ ] 下一条\n\n正文', '顶级空项退出后立即写正文，不遗留占位')

  const ordered = '10. 甲\n11. 乙\n12. 丙'
  await reset(ordered)
  await activate(0, ordered.indexOf('乙') + 1)
  key('Tab')
  key('Enter')
  type('新增')
  await check('10. 甲\n    1. 乙\n    2. 新增\n12. 丙', '两位父编号下续写子项，后项源码不变')
  ck(editorState.v.nodeAt(0)?.querySelectorAll('ol ol li').length === 2, '有序子项实际渲染为第二层')
}
