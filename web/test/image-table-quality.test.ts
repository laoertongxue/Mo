import test from 'node:test'
import assert from 'node:assert/strict'
import { editImage, changeImagePath, resetImageWidth } from '../src/editor/image-tools.ts'
import { imageWidths, withImageAlt, withImageWidth, tableCellStart, tableInsertColAt, tableRowCount } from '../src/markup-edit.ts'
import { insertTableRow } from '../src/editor/table-tools.ts'

test('替换同路径第二张图片，保留标题、宽度和普通链接', () => {
  const src = '![甲](a(1).png) [链接](a(1).png) ![乙](a(1).png "标题"){width=88}'
  assert.equal(editImage(src, 'a(1).png', 1, t => changeImagePath(t, 'b (2).png')),
    src.replace('乙](a(1).png', '乙](b%20%282%29.png'))
})

test('转义图片和代码不占用重复序号，尖括号路径支持空格', () => {
  const src = '\\![例](a.png) `![例](a.png)` ![图](<a.png>)'
  assert.equal(editImage(src, 'a.png', 0, t => changeImagePath(t, 'b c.png')), src.replace('<a.png>', '<b%20c.png>'))
})

test('图注保留括号、引号、美元符号，缩放后仍可按原路径编辑', () => {
  const md = withImageAlt('![旧](a.png "标题")', '', '图[1] "A&B"')
  assert.equal(md, '![图\\[1\\] "A&B"](a.png "标题")')
  const html = withImageWidth(md, '', 120)
  assert.match(html, /alt="图\[1\] &quot;A&amp;B&quot;"/)
  assert.match(html, /title="标题"/)
  assert.equal(editImage(html, 'a.png', 0, resetImageWidth), html.replace(' width="120"', ''))
})

test('混合引用按源码顺序读取，HTML 属性内容不参与匹配', () => {
  const tag = `<img alt="it's $& > width=99" src='a?x=1&amp;y=2' width="80">`
  assert.deepEqual(imageWidths(tag + ' ![乙](b){width=90}'), [{url:'a?x=1&y=2', width:80}, {url:'b', width:90}])
  assert.equal(withImageAlt(tag, '', '$& "图"'), `<img alt="$&amp; &quot;图&quot;" src='a?x=1&amp;y=2' width="80">`)
  assert.equal(resetImageWidth(tag), tag.replace(' width="80"', ''))
})

test('无外竖线表末列右侧插列后可定位空格', () => {
  const next = tableInsertColAt('a | b\r\n--- | ---\r\nx | y', 1)
  assert.equal(tableRowCount(next), 2)
  assert.ok(tableCellStart(next, 1, 2) != null)
})

test('越界插行不改表，末尾插行保留列宽', () => {
  const src = '|a|b|\n|---|---|\n|x|y|\n<!-- mo-cols: 80,90 -->'
  for (const row of [-1, 0, 3]) assert.equal(insertTableRow(src, row, 0), src)
  assert.equal(insertTableRow(src, 2, 0), src.replace('<!--', '|  |  |\n<!--'))
})

test('替换只改目标 src，正文、同名后缀和链接保持原样', () => {
  const src = 'a.png [链接](a.png) ![甲](ba.png) <img src="a.png" alt="a.png"> ![乙](a.png)'
  assert.equal(editImage(src, 'a.png', 0, token => changeImagePath(token, 'b?a=1&b=2')),
    src.replace('src="a.png"', 'src="b?a=1&amp;b=2"'))
  assert.equal(withImageAlt('![甲](ba.png)', 'a.png', '乙'), '![甲](ba.png)')
})
