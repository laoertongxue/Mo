import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isHtmlTable, tableMerge, tableSetColWidth, tableColWidths, tableInsertColAt,
  tableRowCount, withImageWidth, imageWidths,
} from '../src/markup-edit.ts'
import { editImage, imageKey } from '../src/editor/image-tools.ts'

test('向右、向下和反向框选都按阅读顺序保留各格内容，重复文字也保留', () => {
  const src = '| 甲 | 乙 | 丙 |\n| :---: | --- | --- |\n| **原文** | 原文 | 旁列 |\n| | [附件](a.pdf "下载") | 末格 |'
  assert.ok(tableMerge(src, 1, 0, 1, 1).includes('<td colspan="2" style="text-align:center"><strong>原文</strong><br>原文</td>'))
  assert.ok(tableMerge(src, 0, 1, 1, 1).includes('<th rowspan="2">乙<br>原文</th>'))
  const merged = tableMerge(src, 2, 1, 1, 0)
  assert.ok(merged.includes('<strong>原文</strong><br>原文<br><a href="a.pdf" title="下载">附件</a>'))
  assert.ok(merged.includes('<td>旁列</td>') && merged.includes('<td>末格</td>'))
  assert.equal(tableRowCount(merged), 3)
  assert.equal(tableMerge(merged, 1, 0, 1, 1), merged)
})

test('整行合并保留空首格之后的图片、标题、代码和转义，容器前后内容及行尾不变', () => {
  const src = '> 前文\r\n>\r\n> | a | b |\r\n> | --- | --- |\r\n> | | ![图](a.png "原图"){width=90} |\r\n' +
    '> | <img src="b.png" alt="乙" title="图二"> | `a\\|b` |\r\n> <!-- mo-cols: 90,0 -->\r\n\r\n'
  const next = tableMerge(src, 1, 0, 2, 1)
  assert.ok(isHtmlTable(next))
  assert.ok(next.includes('<td colspan="2"><img src="a.png" alt="图" title="原图" width="90"><br>' +
    '<img src="b.png" alt="乙" title="图二"><br><code>a|b</code></td>'))
  assert.ok(next.startsWith('> 前文\r\n>\r\n> <table>'))
  assert.ok(next.endsWith('> </table>\r\n> <!-- mo-cols: 90,0 -->\r\n\r\n'))
  assert.equal(tableRowCount(next), 2)
  assert.deepEqual(tableColWidths(next), [90, 0])
})

test('拖宽只写表尾注释，原分隔符、尾随空白、换行和真实正文都保留', () => {
  const src = '> | 标题 | 右列 |\r\n> | :-: | --------: |\r\n> | <!-- mo-cols: 1,2 --> | 乙 |  '
  const rest = '\r\n>\r\n> 后文\r\n'
  const sized = tableSetColWidth(src + rest, 0, 199)
  assert.equal(sized, src + '\r\n> <!-- mo-cols: 199,0 -->' + rest)
  assert.equal(tableSetColWidth(sized, 1, 201), sized.replace('199,0', '199,201'))
  const tail = '\r\n  \r\n'
  const first = tableSetColWidth(src + tail, 1, 120)
  assert.equal(first, src + '\r\n> <!-- mo-cols: 0,120 -->' + tail)
  assert.equal(tableSetColWidth(first, 1, 140), first.replace('0,120', '0,140'))
})

test('调 HTML 列宽不重建作者的 colgroup，不误改属性文字或旁列', () => {
  const src = '<table><colgroup class="原"><col title="width:95px" style="color:red;width:80px">' +
    '<!-- 保留 --><col data-id="乙" width="120"></colgroup><tr><td>A</td><td>B</td></tr></table>\n'
  const sized = tableSetColWidth(src, 0, 188)
  assert.equal(sized, src.replace('width:80px', 'width:188px').trimEnd() + '\n<!-- mo-cols: 188,120 -->\n')
  assert.equal(tableSetColWidth(sized, 0, 188), sized)
  assert.ok(!tableInsertColAt(src, 0).includes('mo-cols'))
})

test('图片转 HTML 后转义竖线不破坏表格，同路径前一张、标题、链接及后列不丢', () => {
  const src = '| 图片 | 说明 |\n| --- | --- |\n| ![甲](a.png) ![乙\\|丙](a.png "A\\|B") | [附件](a.png) |'
  const next = editImage(src, 'a.png', 1, token => withImageWidth(token, '', 240))
  assert.equal(next, src.replace('![乙\\|丙](a.png "A\\|B")', '<img src="a.png" alt="乙&#124;丙" title="A&#124;B" width="240">'))
  assert.deepEqual(imageWidths(next), [{ url: 'a.png', width: 240 }])
  assert.ok(tableMerge(next, 1, 0, 1, 1).includes('<a href="a.png">附件</a>'))
})

test('中文相对图片和 URL 转义指向同一图片，缩放只改命中的那一次', () => {
  const encoded = './%E5%9B%BE%201.png'
  assert.equal(imageKey(encoded), './图 1.png')
  assert.equal(imageKey('%25E5.png'), '%E5.png')
  for (const url of ['%2e%2e/a', 'a%2Fb', '%xx', 'a%5cb', 'https://example.org/a%20b']) {
    assert.equal(imageKey(url), url)
  }
  const raw = '![甲](<./图 1.png>) ![乙](' + encoded + ' "标题")'
  assert.equal(editImage(raw, encoded, 1, x => withImageWidth(x, '', 240)),
    '![甲](<./图 1.png>) <img src="' + encoded + '" alt="乙" title="标题" width="240">')
})
