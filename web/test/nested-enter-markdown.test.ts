import assert from 'node:assert/strict'
import test from 'node:test'
import { tryListEnter } from '../src/list-enter.ts'
import { indentSelection } from '../src/editor/indent.ts'

for (const [before, after] of [
  ['> > 09) [X]  甲|乙', '> > 09) [X]  甲\n> > 10) [ ]  |乙'],
  ['+ [x]\t 甲|', '+ [x]\t 甲\n+ [ ]\t |'],
  ['> - 父|\n>   - 子\n> - 后', '> - 父\n>   - 子\n> - |\n> - 后'],
  ['> > 甲|乙', '> > 甲\n> > |乙'],
  ['> > - [ ] |', '> > |'],
  ['> > |', '> |'],
  ['> |', '\u200b|'],
  ['1) 父\n   - |', '1) 父\n2) |'],
  ['> ~~~\n> - 示例|\n> ~~~', '> ~~~\n> - 示例\n> |\n> ~~~'],
] as const) {
  test(before, () => {
    assert.deepEqual(tryListEnter(before.replace('|', ''), before.indexOf('|')), {
      value: after.replace('|', ''), sel: after.indexOf('|'),
    })
  })
}

test('引用内列表缩进和反向缩进保留引用层级、选区', () => {
  const value = '> - 甲\n> - [ ] 乙'
  const next = indentSelection(value, value.length, 0, false)!
  assert.equal(next.value, '>   - 甲\n>   - [ ] 乙')
  assert.deepEqual(indentSelection(next.value, 0, next.end, true), { value, start: 0, end: value.length })
  assert.deepEqual(indentSelection('> - 甲', 5, 5, false), { value: '>   - 甲', start: 7, end: 7 })
  assert.equal(indentSelection('> - 甲', 5, 5, true), null)
})

test('Shift+Enter 续行按有序标记宽度缩进，不复制复选框', () => {
  const line = '> 12) [X] 内容'
  const value = line + '\\' + '\n>     '
  assert.deepEqual(tryListEnter(line, line.length, true), { value, sel: value.length })
})

test('前缀中间不强制移动光标，围栏内不生成任务项', () => {
  assert.equal(tryListEnter('- [x] 内容', 3), null)
  const code = '- ~~~\n  - [ ] 示例'
  assert.equal(tryListEnter(code, code.length), null)
})

test('多行反向缩进时选区终点不越过末行的引用符', () => {
  const value = '>   - 甲\n>   - 乙'
  assert.deepEqual(indentSelection(value, 0, value.indexOf('\n') + 2, true), {
    value: '> - 甲\n> - 乙', start: 0, end: '> - 甲\n>'.length,
  })
})
