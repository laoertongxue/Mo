import { test } from 'node:test'
import assert from 'node:assert/strict'
import { markdownGrid, tableColWidths } from '../src/markup-edit.ts'
import { gridCell, clearGrid, deleteCellText, parseTsv, encodeTsv, fillGrid, locateCell } from '../src/table-grid.ts'
import { inlineDelete, inlineMap, inlineStep, joinInlineWidth } from '../src/inline-edit.ts'

test('段落接缝将同种成对样式合一，保留字面标记及不同样式', () => {
  for (const mark of ['**','*','~~','==','__','_','***']) {
    assert.equal(joinInlineWidth('前 '+mark+'加急'+mark,mark+'交货'+mark+' 后'),mark.length)
  }
  for (const [a,b] of [['字面**','**后**'], ['**前**','*后*'], ['**前**','**未闭合'],
      ['前\\*','*后*'], ['**前**','***后***'],['**前**',' **后**'],['***','***']]) {
    assert.equal(joinInlineWidth(a,b),0, a+' / '+b)
  }
})

const base = '| 物料 | **数量** |\r\n| :--- | ---: |\r\n| 线 | 3 |\r\n<!-- mo-cols: 100,120 -->'
const grid = markdownGrid(base)!

test('制表符数据往返，保留空格、双引号、空列与格内换行', () => {
  const rows = [['前', '一\n二','含"引号"'], ['  中文 ', '', '\t'],['末','','']]
  assert.deepEqual(parseTsv(encodeTsv(rows)+'\r\n'), rows)
  assert.deepEqual(parseTsv('甲\t\t乙\r\n丙\t丁\t\r\n'), [['甲','','乙'],['丙','丁','']])
  assert.deepEqual(parseTsv('甲\t"无闭合\t乙'), [['甲','"无闭合','乙']])
  assert.equal(parseTsv('\t'.repeat(50000)), null)
})

test('从第二列补行补列，保留原有文字、对齐、列宽与 CRLF', () => {
  const change = fillGrid(base, grid, 1, 1, [['5','A|B'],['6','上海\n杭州']])!
  assert.equal(change.value,'| 物料 | **数量** |  |\r\n| :--- | ---: | --- |\r\n| 线 | 5 | A\\|B |\r\n|  | 6 | 上海<br>杭州 |\r\n<!-- mo-cols: 100,120 -->')
  assert.deepEqual(tableColWidths(change.value),[100,120])
  assert.equal(change.at,change.value.indexOf('杭州')+2)
})

test('反向矩形清空时保留表头和其他列', () => {
  const src='|甲|乙|丙|\n|:--|--:|---|\n|一|二|三|\n|四|五|六|'
  const g = markdownGrid(src)!
  const out = clearGrid(src,g,{r0:2,c0:2,r1:1,c1:1})!
  assert.equal(out.value,'|甲|乙|丙|\n|:--|--:|---|\n|一|  |  |\n|四|  |  |')
  assert.equal(out.at, out.value.indexOf('一|')+4)
})

test('空列、格首和格尾不能删除隐藏分隔符或跳入对齐行', () => {
  const cell = gridCell(base,grid,1,1)!
  assert.equal(locateCell(base,grid,base.indexOf('---:')),null)
  assert.equal(deleteCellText(base,cell,cell.start,cell.start,-1),null)
  assert.equal(deleteCellText(base,cell,cell.end,cell.end,1),null)
  const blank = deleteCellText(base,cell,cell.end,cell.end,-1)!
  assert.equal(blank.value,base.replace('3',''))
  assert.equal(deleteCellText(blank.value,gridCell(blank.value,markdownGrid(blank.value)!,1,1)!,blank.at,blank.at,-1),null)
})

test('单元格内删除完整表情、换行标记和转义竖线', () => {
  for (const unit of ['🧑🏽‍💻','<br>','\\|','&lt;']) {
    const src=base.replace('3','前'+unit+'后')
    const cell=gridCell(src,markdownGrid(src)!,1,1)!
    const i=src.indexOf('后')
    assert.equal(deleteCellText(src,cell,i,i,-1)!.value,base.replace('3','前后'))
  }
})

test('无外竖线的表格边缘删空仍保留列数，容器和代码不当作普通表格', () => {
  const src='甲 | 乙\n--- | ---\n一 | 二'
  const cell=gridCell(src,markdownGrid(src)!,1,0)!
  const out=deleteCellText(src,cell,cell.end,cell.end,-1)!
  assert.equal(markdownGrid(out.value)?.rows[1]?.cells.length,2)
  assert.equal(markdownGrid('> 甲 | 乙\n> --- | ---\n> 一 | 二'),null)
  assert.equal(markdownGrid('```\n'+src+'\n```'),null)
})

test('光标按可见字符穿过粗体，双向按一次只移动一个字', () => {
  const map=inlineMap('本周**交付**安排','本周交付安排')!
  assert.equal(inlineStep(map,6,1),9)
  assert.equal(inlineStep(map,8,-1),5)
  assert.equal(inlineStep(map,4,-1),1)
  assert.equal(inlineStep(map,2,1),5)
  assert.equal(inlineDelete(map,8,8,-1)?.value,'本周**交**安排')
  assert.equal(inlineDelete(map,4,6,-1)?.value,'本周安排')
  assert.equal(inlineDelete(map,1,5,1)?.value,'本**付**安排')
})

test('最后一个格式字符删除时再移除成对标记，未解析的文字不隐藏', () => {
  for (const s of ['**字**','_字_','~~字~~','==字==','`字`','[字](https://example.org/a_(b))','***字***']) {
    const m=inlineMap('甲'+s+'乙','甲字乙')!
    assert.equal(inlineDelete(m,1,1,1)?.value,'甲乙')
    assert.equal(inlineDelete(m,s.length+1,s.length+1,-1)?.value,'甲乙')
  }
  assert.equal(inlineMap('字面[方括号]','字面[方括号]'),null)
  assert.equal(inlineMap('**样例**','**样例**'),null)
})

test('组合表情按一个字素删除，保留相邻样式', () => {
  const face='👨‍👩‍👧'
  const src='上**'+face+'**_后_'
  assert.equal(inlineDelete(inlineMap(src,'上'+face+'后')!,1,1,1)?.value,'上_后_')
})
