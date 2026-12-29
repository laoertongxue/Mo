import assert from 'node:assert/strict'
import test from 'node:test'
import { indentSelection } from '../src/editor/indent.ts'
import { tryListEnter } from '../src/list-enter.ts'

function at(text: string, shift = false) {
  const pos = text.indexOf('|')
  const next = indentSelection(text.replace('|', ''), pos, pos, shift, 'list')
  if (!next) return null
  assert.equal(next.start, next.end)
  return next.value.slice(0, next.start) + '|' + next.value.slice(next.start)
}

test('反向选中多项和部分子项，末项未选的子树、续行和内部空行整体移动', () => {
  const value = '- 上\n- [x] 甲😀\n  - 子\n- 乙\n\n  续行\n  - [ ] 丙\n- 下'
  const a = value.indexOf('😀')
  const b = value.indexOf('乙') + 1
  const moved = indentSelection(value, b, a, false, 'list')!
  assert.deepEqual(moved, {
    value: '- 上\n  - [x] 甲😀\n    - 子\n  - 乙\n\n    续行\n    - [ ] 丙\n- 下',
    start: a + 2, end: b + 6,
  })
  assert.deepEqual(indentSelection(moved.value, moved.start, moved.end, true, 'list'), { value, start: a, end: b })
})

test('连续两次 Tab 和反向操作只影响有合法父项的层级，行首终点排除后一项', () => {
  const text = '- 甲\n  - 乙\n- 丙|丁\n- 后'
  const one = at(text)!
  const two = at(one)!
  assert.equal(two, '- 甲\n  - 乙\n    - 丙|丁\n- 后')
  assert.equal(at(two), null)
  assert.equal(at(at(two, true)!, true), text)
  assert.equal(at(text, true), null)
  const value = '- 上\n- 乙\n- 丙\n- 下'
  const end = value.indexOf('- 下')
  assert.deepEqual(indentSelection(value, 4, end, false, 'list'), {
    value: '- 上\n  - 乙\n  - 丙\n- 下', start: 4, end: end + 4,
  })
})

test('有序标记宽度、引用及任务状态不混入层级，子列表单独编号', () => {
  const text = '> 9) [x] 上\n> 10) [X] 甲|\n>     - 子\n> 11) 下'
  const moved = at(text)!
  assert.equal(moved, '> 9) [x] 上\n>    1) [X] 甲|\n>       - 子\n> 11) 下')
  assert.equal(at(moved, true), text)
  assert.equal(at('10. 甲\n11. 乙|'), '10. 甲\n    1. 乙|')
  assert.equal(at('1. 甲\n   1. 子\n2. 乙|'), '1. 甲\n   1. 子\n   2. 乙|')
  assert.equal(at('10. 甲\n    - 子|', true), '10. 甲\n- 子|')
})

test('不把正文首项缩成代码、不更改围栏内示例，不跨越引用或未选正文', () => {
  assert.equal(at('- 首|\n- 次'), null)
  assert.equal(at('- 甲\n  ~~~\n  - 例|\n  ~~~'), null)
  assert.equal(at('> - 甲\n- 外|'), null)
  assert.equal(at('- 甲\n- 乙|\n\n尾段\n  缩进'), '- 甲\n  - 乙|\n\n尾段\n  缩进')
  assert.equal(at('- 甲\n- 乙|\n  ~~~\n  - 示例\n  ~~~\n- 丙'),
    '- 甲\n  - 乙|\n    ~~~\n    - 示例\n    ~~~\n- 丙')
})

test('多级空任务一次退出一级，父级序号及正文占位正确', () => {
  let value = '9) [X] 父\n   - [x] 子\n     - [ ] '
  for (const expected of ['9) [X] 父\n   - [x] 子\n   - [ ] ', '9) [X] 父\n   - [x] 子\n10) [ ] ', '9) [X] 父\n   - [x] 子\n\n\u200b']) {
    assert.deepEqual(tryListEnter(value, value.length), { value: expected, sel: expected.length })
    value = expected
  }
})

test('父项后续写绕过松散子树，Shift+Enter 的续行可以继续任务', () => {
  const value = '- 上\n\n  - 子\n\n  说明\n- 后'
  const result = tryListEnter(value, 3)!
  assert.equal(result.value, '- 上\n\n  - 子\n\n  说明\n- \n- 后')
  assert.equal(result.sel, result.value.indexOf('\n- 后'))
  const parent = '09) [x] 已办'
  const next = tryListEnter(parent, parent.length, true)!.value + '附注'
  assert.equal(tryListEnter(next, next.length)?.value, next + '\n10) [ ] ')
})

test('缩进续行时带上所属父项，裸标记空项能退一级，源码顶级反缩进不剥掉子树', () => {
  const body = '- 上\n- 甲\n  续|行\n  - 子\n- 后'
  assert.equal(at(body), '- 上\n  - 甲\n    续|行\n    - 子\n- 后')
  assert.equal(at(at(body)!, true), body)
  assert.equal(tryListEnter('- 父\n  -', 7)?.value, '- 父\n- ')
  assert.equal(indentSelection(body, 0, body.length, true), null)
})
