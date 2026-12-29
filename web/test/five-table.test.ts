import test from 'node:test'
import assert from 'node:assert/strict'
import { editTableAxis, type AxisEdit } from '../src/editor/table-tools.ts'
import { markdownGrid, tableColWidths, tableCellStart } from '../src/markup-edit.ts'

const original = [
  '| 工序 | 说明 | 件数 |', '| :--- | :---: | ---: |', '| 裁剪 | 棉\\|麻 | 20 |',
  '| 缝制 | **样衣** | 30 |', '| 验货 | 复核🌿 | 40 |', '<!-- mo-cols: 90,150,120 -->', '',
].join('\r\n')

function check(src: string, edit: AxisEdit, r: number, c: number) {
  const out = editTableAxis(src, edit)
  assert.ok(out, JSON.stringify(edit))
  assert.equal(out.at, tableCellStart(out.value, r, c))
  return out.value
}

test('长距换列同移对齐、宽度、转义管道与表头，反向移动逐字还原', () => {
  const edit = { row: 2, axis: 'col', kind: 'move' } as const
  const value = check(original, { ...edit, col: 2, to: 0 }, 2, 0)
  assert.equal(value.split('\r\n')[1], '| ---: | :--- | :---: |')
  assert.ok(value.includes('| 20 | 裁剪 | 棉\\|麻 |'))
  assert.deepEqual(tableColWidths(value), [120,90,150])
  assert.equal(check(value, { ...edit, col: 0, to: 2 }, 2, 2), original)
})

test('每个边界插行、插列，光标留在空格，反删后原文和 CRLF 不变', () => {
  for (const axis of ['row','col'] as const) {
    const vertical = axis === 'row'
    for (let to = vertical ? 1 : 0; to <= (vertical ? 4 : 3); to++) {
      const row = vertical ? to : 2, col = vertical ? 1 : to
      const value = check(original, { axis, row: 2, col: 1, kind: 'insert', to }, row, col)
      assert.equal(value[tableCellStart(value, row, col)!], '|')
      assert.equal(check(value, { axis, row, col, kind: 'delete' }, Math.min(row,3), Math.min(col,2)), original)
    }
  }
})

test('任意两行移动不改分隔行、内容和尾注，覆盖所有上移、下移组合', () => {
  for (const row of [1,2,3]) for (const to of [1,2,3]) {
    if (row === to) continue
    const data = original.split('\r\n')
    data.splice(to + 1, 0, ...data.splice(row + 1, 1))
    assert.equal(check(original, { axis: 'row', kind: 'move', row, col: 0, to }, to, 0), data.join('\r\n'))
  }
})

test('无外框、行尾反斜杠、缺格、部分列宽均保持解析和视觉列号', () => {
  const src = '甲 | 乙 | 丙\n--- | :---: | ---:\n一 | 二 | 末\\\n四 | 五\n<!-- mo-cols: 80 -->'
  const value = check(src, { axis: 'col', row: 1, col: 2, kind: 'move', to: 0 }, 1, 0)
  const grid = markdownGrid(value)!
  assert.ok(grid.rows.every(row => row.cells.length === 3))
  assert.deepEqual(tableColWidths(value), [0,80,0])
  assert.equal(grid.rows[1].line.raw, '| 末\\ |一 | 二 |')
  assert.equal(grid.rows[2].line.raw, '|  |四 | 五|')
  const added = check('甲 | 乙\n--- | ---\n一 | 二', { axis:'col', row:1, col:0, kind:'insert', to:0 }, 1, 0)
  assert.ok(!added.includes('mo-cols'))
})

test('表头、最后一列、空操作、越界、合并表和容器均不误改', () => {
  const row = { axis:'row', row:0, col:0 } as const
  const col = { axis:'col', row:0, col:0 } as const
  for (const edit of [
    { ...row, kind:'move', to:1 }, { ...row, kind:'delete' }, { ...row, kind:'insert', to:0 },
    { ...row, row:2, kind:'move', to:0 }, { ...row, row:1, kind:'move', to:1 },
    { ...col, kind:'move', to:3 }, { ...col, kind:'insert', to:4 }, { ...col, kind:'move', to:NaN },
    { ...col, col:-1, kind:'delete' }, { ...col, col:1.1, kind:'delete' },
  ] as const) assert.equal(editTableAxis(original, edit), null)
  for (const src of [
    '|甲|\n|---|\n|一|', '> 甲 | 乙\n> --- | ---\n> 一 | 二', '- 甲 | 乙\n  --- | ---\n  一 | 二',
    '<table><tr><td colspan="2">甲</td></tr></table>', '甲 | 乙\n--- | ---\n一 | 二 | 三',
    original + '\r\n下文',
  ]) assert.equal(editTableAxis(src, { ...col, kind:'delete' }), null)
  const onlyHead = check('|甲|\n|---|\n|一|', { ...row, row:1, kind:'delete' }, 0, 0)
  assert.equal(check(onlyHead, { ...row, kind:'insert', to:1 }, 1, 0), '|甲|\n|---|\n|  |')
})
