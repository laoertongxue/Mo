import { appSource, functionSource, modules } from './sources.ts'
// 2026-12-18 表格语义/交互深挖修复：转义竖线、Tab 光标落点、合并保留内联/对齐、合并后 HTML 表操作、列宽幂等。
// 纯函数行为测试（不依赖 Rust / DOM）；main.ts 接线另见本文件末尾静态守卫。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  htmlTableInfos,
  isHtmlTable,
  isTable,
  tableAddRow,
  tableAlign,
  tableCaretCell,
  tableCellOffset,
  tableCellStart,
  tableCellStartAtIndex,
  tableColIndex,
  tableColWidths,
  tableDataIndex,
  tableDeleteRow,
  tableDeleteRowAt,
  tableEmptyCellAt,
  tableInsertCol,
  tableInsertColAt,
  tableInsertColTarget,
  tableIndexAt,
  tableMerge,
  tableTargetAt,
  tableNav,
  tableRowCount,
  tableSetColWidth,
} from '../src/markup-edit.ts'

const typeAt = (src: string, caret: number, text: string) => src.slice(0, caret) + text + src.slice(caret)

// ---------------------------------------------------------------------------
// 1) 转义竖线 \|（UX-10 / B-14）：奇数反斜杠转义的竖线是格内字面量，\\| 仍是分隔符
// ---------------------------------------------------------------------------
{
  const src = '| 甲 \\| 乙 | 丙 |\n| --- | --- |\n| 1 \\| 2 | 3 |'
  assert.equal(isTable(src), true)
  assert.equal(tableRowCount(src), 2, 'escaped pipes: header + 1 data row')
  assert.equal(tableDataIndex(src, src.indexOf('乙')), 0, 'escaped pipe stays in first cell')
  assert.equal(tableDataIndex(src, src.indexOf('丙')), 1)
  assert.equal(tableDataIndex(src, src.indexOf('3')), 3)
  assert.equal(tableColIndex(src, src.indexOf('甲')), 0)
  assert.equal(tableColIndex(src, src.indexOf('乙')), 0, 'column after \\| is still col 0')
  assert.equal(tableColIndex(src, src.indexOf('丙')), 1)
  assert.equal(tableColIndex(src, src.indexOf('3')), 1)

  // 加行：2 列 → 2 格（旧实现按裸 | 数成 3 列 → 3 格）
  assert.equal(tableAddRow(src), `${src}\n|  |  |`)

  // 右侧插列：不把「甲 \| 乙」从 \| 处劈开
  const ins = tableInsertColAt(src, 0)
  assert.equal(ins, '| 甲 \\| 乙 |  | 丙 |\n| --- | --- | --- |\n| 1 \\| 2 |  | 3 |')
  // tableInsertCol 用光标所在 cell 定位，光标在转义竖线两侧都属于第 0 列
  assert.equal(tableInsertCol(src, src.indexOf('乙')), ins)
  assert.equal(tableInsertCol(src, src.indexOf('丙')), tableInsertColAt(src, 1))

  // 删除行 / 表头保护
  assert.equal(tableDeleteRowAt(src, 1), '| 甲 \\| 乙 | 丙 |\n| --- | --- |')
  assert.equal(tableDeleteRowAt(src, 0), src, 'header row must not be deleted')
  assert.equal(tableDeleteRow(src, src.indexOf('3')), '| 甲 \\| 乙 | 丙 |\n| --- | --- |')
  assert.equal(tableDeleteRow(src, src.indexOf('甲')), src, 'header row must not be deleted')

  // 对齐不改写含 \| 的格内容
  assert.equal(
    tableAlign(src, 'center'),
    '| 甲 \\| 乙 | 丙 |\n| :---: | :---: |\n| 1 \\| 2 | 3 |',
  )

  // 合并：第一列垂直合并后内容含字面 |，不丢字、不裂成多列
  const merged = tableMerge(src, 0, 0, 1, 0)
  assert.ok(merged.includes('<th rowspan="2">甲 | 乙<br>1 | 2</th>'), 'merged header keeps both literal pipes')
  assert.ok(merged.includes('<th>丙</th>'))
  assert.ok(merged.includes('<td>3</td>'))
  assert.equal(merged.includes('\\|'), false, 'escape consumed in rendered HTML')

  // 列宽：按 2 列数组记账，不因为 \| 多出第 3 列
  const sized = tableSetColWidth(src, 1, 200)
  assert.deepEqual(tableColWidths(sized), [0, 200])
  assert.ok(sized.includes('<!-- mo-cols: 0,200 -->'))
  // 加行/插列时保留注释且注释仍在表体之后
  const added = tableAddRow(sized)
  assert.ok(added.endsWith('\n|  |  |\n<!-- mo-cols: 0,200 -->'))
  const insSized = tableInsertColAt(sized, 0)
  // F-08：在 col0 右侧插新列 → 新空列占 0，原 col1 的 200 右移到 col2
  assert.ok(insSized.endsWith('\n<!-- mo-cols: 0,0,200 -->'), JSON.stringify(insSized.slice(-60)))
  assert.deepEqual(tableColWidths(insSized), [0, 0, 200])
  assert.equal(isTable(insSized), true)

  // Tab 导航与 cell 起点
  assert.equal(tableNav(src, src.indexOf('甲'), 1), src.indexOf('丙'))
  assert.equal(tableNav(src, src.indexOf('丙'), -1), src.indexOf('甲'))
  assert.equal(tableNav(src, src.indexOf('3'), 1), 'add')
  assert.equal(tableCellStart(src, 0, 0), src.indexOf('甲'))
  assert.equal(tableCellStart(src, 0, 1), src.indexOf('丙'))
  assert.equal(tableCellStart(src, 1, 0), src.indexOf('1'))
  assert.deepEqual(tableCaretCell(src, src.indexOf('乙')), { row: 0, cell: 0 }, 'caret cell map stays in first cell across escaped pipe')
}
{
  // \\| （偶数个反斜杠）仍是分隔符；\\\| 才转义。表头 3 格时分隔行也必须是 3 格（否则 comrak 不认表）。
  const even = '| a \\\\| b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |'
  assert.equal(isTable(even), true)
  assert.equal(tableAddRow(even).split('\n').at(-1), '|  |  |  |', 'even backslashes still split: 3 columns')
  assert.equal(tableInsertColAt(even, 0).split('\n')[0], '| a \\\\|  | b | c |')
  const odd3 = '| a \\\\\\| b | c |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(tableAddRow(odd3).split('\n').at(-1), '|  |  |', 'odd backslashes escape the pipe: 2 columns')
  assert.equal(tableCellStart(odd3, 0, 0), odd3.indexOf('a'))
  assert.equal(tableCellStart(odd3, 0, 1), odd3.indexOf('c'))
}

// ---------------------------------------------------------------------------
// 2) Tab / 加行加列光标落点（B-13 / B-20 / UX-04）
// ---------------------------------------------------------------------------
{
  const spaced = '|   x |  y |\n| --- | --- |\n|  z | w |'
  // 内容起点跳过前导空白，不是格区间起点
  assert.equal(tableCellStart(spaced, 0, 0), spaced.indexOf('x'))
  assert.equal(tableCellStart(spaced, 0, 1), spaced.indexOf('y'))
  assert.equal(tableCellStart(spaced, 1, 0), spaced.indexOf('z'))
  // 旧 tableCellOffset 保留“格结构起点”语义（兼容既有调用/测试），不回归
  assert.equal(tableCellOffset(spaced, spaced.indexOf('x'), 1), spaced.indexOf('|', spaced.indexOf('x')) + 1)

  // Tab 向右 → 内容起点；Shift+Tab 向左 → 也放内容起点（一致行为）
  assert.equal(tableNav(spaced, spaced.indexOf('x'), 1), spaced.indexOf('y'))
  assert.equal(tableNav(spaced, spaced.indexOf('y'), -1), spaced.indexOf('x'))
  assert.equal(tableNav(spaced, spaced.indexOf('z'), -1), spaced.indexOf('y'))
  // 首格 Shift+Tab 返回 null，让调用方 preventDefault 留在编辑器（而不是焦点逃逸）
  assert.equal(tableNav(spaced, spaced.indexOf('x'), -1), null)
  // 末格 Tab → 'add'，不是绕回表头第一格
  assert.equal(tableNav(spaced, spaced.indexOf('w'), 1), 'add')
  // 光标在块尾（尾 | 之后/注释之后）时 Tab 也不该绕回表头
  assert.equal(tableNav(spaced, spaced.length, 1), 'add')
  assert.equal(tableNav(spaced, spaced.length, -1), spaced.indexOf('w'))

  // 末格 Tab 加行：新行第一格内容起点；直接输入落在格内而不是尾 | 之外
  const next = tableAddRow(spaced)
  const row = tableRowCount(next) - 1
  const caret = tableCellStart(next, row, 0)
  assert.ok(caret != null, 'new row first cell caret exists')
  assert.equal(tableNav(spaced, spaced.indexOf('w'), 1), 'add')
  let typed = typeAt(next, caret, 'new')
  assert.equal(tableColIndex(typed, caret), 0, 'typed text belongs to first column')
  assert.equal(tableDataIndex(typed, caret), 4, 'typed text is inside new row first cell')
  assert.equal(tableRowCount(typed), 3)
  const lastLine = typed.split('\n').at(-1)!
  assert.ok(lastLine.startsWith('|') && lastLine.endsWith('|'), 'new row keeps outer pipes')
  assert.ok(lastLine.includes('new'), 'typed text visible in row')
  assert.ok(lastLine.indexOf('new') < lastLine.lastIndexOf('|'), 'typed text is before trailing pipe, inside the cell')

  // 右侧加列（菜单场景）：新列内容起点落在新增空列，输入不会跑到表外
  const ins = tableInsertColAt(spaced, 0)
  const c2 = tableCellStart(ins, 0, 1)
  assert.ok(c2 != null)
  typed = typeAt(ins, c2, 'k')
  assert.equal(tableColIndex(typed, c2), 1, 'typed text lands in the new column')
  assert.equal(isTable(typed), true)
  assert.equal(tableRowCount(typed), 2)
  assert.ok(typed.split('\n')[0]!.includes('k'))
}
{
  // 无首尾竖线的表也按内容起点
  const plain = 'a | b | c\n--- | --- | ---\n1 | 2 | 3'
  assert.equal(tableNav(plain, 0, 1), plain.indexOf('b'))
  assert.equal(tableNav(plain, plain.indexOf('b'), -1), 0)
  assert.equal(tableNav(plain, plain.indexOf('c'), 1), plain.indexOf('1'), 'header last cell Tab goes to next row first cell')
  assert.equal(tableNav(plain, plain.indexOf('3'), 1), 'add')
  assert.equal(tableCellStart(plain, 1, 2), plain.indexOf('3'))
}
{
  // CRLF 文档：加行/插列/列宽都保持 CRLF，不混入裸 LF
  const crlf = '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |'
  assert.equal(tableAddRow(crlf), '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n|  |  |')
  const sized = tableSetColWidth(crlf, 1, 200)
  assert.ok(sized.endsWith('\r\n<!-- mo-cols: 0,200 -->'))
  assert.equal(tableAddRow(sized), '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n|  |  |\r\n<!-- mo-cols: 0,200 -->')
  assert.equal(tableCellStart(crlf, 0, 1), crlf.indexOf('b'))
  assert.equal(tableNav(crlf, crlf.indexOf('a'), 1), crlf.indexOf('b'))
  const mergedCrlf = tableMerge(crlf, 1, 0, 1, 0)
  assert.equal(/(?<!\r)\n/.test(mergedCrlf), false, 'merge keeps CRLF in CRLF docs')
  assert.equal(tableAddRow(mergedCrlf).includes('\r\n<tr><td></td><td></td></tr>\r\n'), true)
}

// ---------------------------------------------------------------------------
// 3) 合并保留内联 Markdown / 表头 / 对齐 / 列宽；不输出空 <tr></tr>
// ---------------------------------------------------------------------------
{
  const md =
    '| **粗体** | `code` | [链接](https://e.com) |\n' +
    '| :---: | ---: | :--- |\n' +
    '| 甲 ==高亮== | *斜体* | ~~删~~ |\n' +
    '| 4 | 5 | 6 |'
  const merged = tableMerge(md, 0, 0, 0, 1)
  assert.equal(isTable(merged), false)
  assert.equal(isHtmlTable(merged), true)
  // 表头 <th>，合并的左上格带 colspan/rowspan + 对齐
  assert.ok(
    merged.includes('<th colspan="2" style="text-align:center"><strong>粗体</strong><br><code>code</code></th>'),
    'header th keeps colspan/style and both inline formats',
  )
  assert.ok(
    merged.includes('<th style="text-align:left"><a href="https://e.com">链接</a></th>'),
    'link rendered as HTML in header th',
  )
  // 数据格保留内联格式与各自列对齐
  assert.ok(merged.includes('<td style="text-align:left"><del>删</del></td>'))
  assert.ok(merged.includes('<td style="text-align:center">甲 <mark>高亮</mark></td>'))
  assert.ok(merged.includes('<td style="text-align:right"><em>斜体</em></td>'))
  assert.ok(merged.includes('<td style="text-align:center">4</td><td style="text-align:right">5</td><td style="text-align:left">6</td>'))
  // 不再出现字面 Markdown
  for (const literal of ['**粗体**', '[链接]', '==高亮==', '*斜体*', '~~删~~', '`code`']) {
    assert.equal(merged.includes(literal), false, `no literal markdown: ${literal}`)
  }
  // 被合并的格不再单独占列，原内容只出现一次。
  assert.equal((merged.match(/<th\b/g) ?? []).length, 2)
  assert.equal((merged.match(/<code>code<\/code>/g) ?? []).length, 1)
  assert.ok(merged.includes('<thead>') && merged.includes('<tbody>'))
  assert.equal(merged.includes('</th></tr>\n<tr><td colspan="2"'), false)

  // 垂直合并保留 rowspan（右侧还有未覆盖列时）
  const part = '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |'
  const pm = tableMerge(part, 1, 0, 2, 0)
  assert.ok(pm.includes('<th>a</th>') && pm.includes('<th>b</th>') && pm.includes('<th>c</th>'))
  assert.ok(pm.includes('<td rowspan="2">1<br>4</td>'), 'partial vertical merge keeps rowspan and both texts')
  assert.ok(pm.includes('<tr><td>5</td><td>6</td></tr>'), 'row covered only in col 0 still emitted')
  assert.equal(tableRowCount(pm), 3)

  // 整行宽合并：不为完全被 rowspan 覆盖的行输出空 <tr></tr>，且不残留会吞新行的 rowspan
  const full = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
  const fm = tableMerge(full, 1, 0, 2, 1)
  assert.equal(fm.includes('<tr></tr>'), false, 'no empty <tr></tr> for fully covered row')
  assert.equal((fm.match(/<tr>/g) ?? []).length, 2, 'header row + one merged body row')
  assert.equal(tableRowCount(fm), 2)
  assert.equal(fm.includes('rowspan'), false, 'effective rowspan shrinks when covered rows are dropped')
  assert.ok(fm.includes('<td colspan="2">1<br>2<br>3<br>4</td>'))
  // 合并后还能正常“下方加一行”，新行 2 格且光标在第一格
  const fmAdded = tableAddRow(fm)
  assert.ok(fmAdded.includes('<tr><td></td><td></td></tr>'), 'HTML add row emits correct td count')
  assert.equal(tableRowCount(fmAdded), 3)
  let c = tableCellStart(fmAdded, 2, 0)
  assert.ok(c != null)
  c = tableCellStart(fmAdded, tableRowCount(fmAdded) - 1, 0)!
  const fmTyped = typeAt(fmAdded, c, 'x')
  assert.ok(fmTyped.includes('<td>x</td><td></td>'), 'typing in new row first cell stays inside td')
}
{
  // 行内 Markdown 细节：<br>、原始 <mark>、转义、实体、代码内字面、图片、双链、强调嵌套
  const inline =
    '| a<br>b | <mark>hi</mark> | \\*no\\* | &amp; &#65; |\n' +
    '| --- | --- | --- | --- |\n' +
    '| `**x** & <y>` | ~~d~~ | **b** | ![猫](cat.png) |'
  const im = tableMerge(inline, 1, 0, 1, 0)
  assert.ok(im.includes('<th>a<br>b</th>'), '<br> preserved in cell')
  assert.ok(im.includes('<th><mark>hi</mark></th>'), 'raw <mark> preserved')
  assert.ok(im.includes('<th>*no*</th>'), 'backslash escapes make literal stars, not emphasis')
  assert.ok(im.includes('<th>&amp; &#65;</th>'), 'HTML entities preserved, not double-escaped')
  assert.ok(im.includes('<td><code>**x** &amp; &lt;y&gt;</code></td>'), 'code span literal content escaped')
  assert.ok(im.includes('<td><del>d</del></td>'))
  assert.ok(im.includes('<td><strong>b</strong></td>'))
  assert.ok(im.includes('<td><img src="cat.png" alt="猫"></td>'))

  const extra =
    '| 1 | 2 | 3 |\n| --- | --- | --- |\n' +
    '| **[l](u)** | ![w](cat.png){width=240} | [[笔记]] |\n' +
    '| [x](https://e.com/a_(b)) | `a\\|b` | plain |'
  const em = tableMerge(extra, 1, 0, 1, 0)
  assert.ok(em.includes('<td><strong><a href="u">l</a></strong></td>'))
  assert.ok(em.includes('<td><img src="cat.png" alt="w" width="240"></td>'))
  assert.ok(em.includes('<td>[[笔记]]</td>'), 'wikilink text kept for enhanceWikilinks')
  assert.ok(em.includes('<td><a href="https://e.com/a_(b)">x</a></td>'), 'balanced parens in link URL')
  assert.ok(em.includes('<td><code>a|b</code></td>'), 'escaped pipe inside code renders as literal pipe, not a split cell')
}
{
  // 安全：危险 scheme / 原始脚本 / 事件属性不得原样进入 HTML
  const unsafe =
    '| [x](javascript:alert(1)) | <script>alert(1)</script> | <a href="javascript:alert(1)" onclick="x()">a</a> |\n' +
    '| --- | --- | --- |\n' +
    '| ![i](data:text/html;base64,xx) | ![ok](data:image/png;base64,AA) | <img src="cat.png" onerror="x()" width="120"> |'
  const um = tableMerge(unsafe, 1, 0, 1, 0)
  assert.equal(/href="javascript:/i.test(um), false, 'javascript href dropped')
  assert.equal(um.includes('<script'), false, 'raw script escaped')
  assert.ok(um.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.equal(um.includes('onerror'), false, 'event handlers stripped')
  assert.equal(um.includes('onclick'), false)
  assert.equal(um.includes('data:text/html'), false, 'data:text/html image rejected')
  assert.ok(um.includes('<img src="data:image/png;base64,AA" alt="ok">'), 'data:image allowed for images')
  assert.ok(um.includes('<img src="cat.png" alt="" width="120">'))
  assert.ok(um.includes('<td>x</td>') || um.includes('javascript:alert(1)') === false)
}
{
  // 列宽随合并保留：<colgroup> + 注释；读取兼容 colgroup；设置幂等，不重复累积注释
  const base = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  const sized = tableSetColWidth(base, 1, 200)
  assert.deepEqual(tableColWidths(sized), [0, 200], 'placeholder 0 preserved')
  const wm = tableMerge(sized, 1, 0, 1, 0)
  assert.ok(wm.includes('<colgroup><col><col style="width:200px"></colgroup>'), 'colgroup preserves widths')
  assert.ok(wm.endsWith('<!-- mo-cols: 0,200 -->'), 'mo-cols comment preserved after merge')
  assert.deepEqual(tableColWidths(wm), [0, 200])
  // 没有注释时也能从 colgroup 读回
  const noComment = wm.replace(/\n<!-- mo-cols:[\s\S]*?-->/, '')
  assert.deepEqual(tableColWidths(noComment), [0, 200], 'read widths from colgroup')

  // HTML 表上继续拖列宽：更新 colgroup 与唯一注释，连续调用幂等
  const onceHtml = tableSetColWidth(wm, 0, 180)
  assert.deepEqual(tableColWidths(onceHtml), [180, 200])
  assert.equal((onceHtml.match(/<!--\s*mo-cols:/g) ?? []).length, 1, 'HTML table keeps single mo-cols comment')
  assert.equal((onceHtml.match(/<colgroup>/g) ?? []).length, 1)
  assert.ok(onceHtml.includes('<colgroup><col style="width:180px"><col style="width:200px"></colgroup>'))
  assert.equal(tableSetColWidth(onceHtml, 0, 180), onceHtml, 'HTML col width set is idempotent')
  const twiceHtml = tableSetColWidth(onceHtml, 1, 240)
  assert.deepEqual(tableColWidths(twiceHtml), [180, 240])
  assert.equal((twiceHtml.match(/<!--\s*mo-cols:/g) ?? []).length, 1)

  // Markdown 表列宽：幂等，且旧稿里重复注释会被收成一条
  const mdTwice = tableSetColWidth(tableSetColWidth(base, 0, 180), 0, 180)
  assert.equal(mdTwice, tableSetColWidth(base, 0, 180))
  assert.equal((mdTwice.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  const dup = `${base}\n<!-- mo-cols: 100,0 -->\n<!-- mo-cols: 120,0 -->`
  const dupFixed = tableSetColWidth(dup, 0, 180)
  assert.equal((dupFixed.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  assert.deepEqual(tableColWidths(dupFixed), [180, 0])
  assert.ok(tableColWidths(dupFixed).length === 2)
}

// ---------------------------------------------------------------------------
// 4) 合并后的 HTML 表：可加行/插列/删行/Tab/列宽；对齐与再合并安全 no-op
// ---------------------------------------------------------------------------
{
  const base3 = '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |'
  // 合并首列上两行：header th a 带 rowspan=2；第二行被覆盖第 0 列
  const merged = tableMerge(base3, 0, 0, 1, 0)
  assert.equal(isHtmlTable(merged), true)
  assert.equal(isTable(merged), false)
  assert.equal(tableRowCount(merged), 3)
  assert.ok(merged.includes('<th rowspan="2">a<br>1</th>'))
  const atText = (text: string) => merged.indexOf(`>${text}<`) + 1
  // rowspan 覆盖区不能当独立格；右侧格按视觉列定位
  assert.equal(tableCellStart(merged, 0, 0), atText('a'))
  assert.equal(tableCellStart(merged, 0, 1), atText('b'))
  assert.equal(tableCellStart(merged, 1, 0), null, 'rowspan-covered cell has no own td')
  assert.equal(tableCellStart(merged, 1, 1), atText('2'))
  assert.equal(tableCellStart(merged, 2, 0), atText('4'))
  assert.deepEqual(tableCaretCell(merged, atText('b')), { row: 0, cell: 1 })
  assert.deepEqual(tableCaretCell(merged, atText('2')), { row: 1, cell: 0 })
  assert.equal(tableCellStartAtIndex(merged, 1, 0), atText('2'), 'DOM child-index start skips the rowspan-covered column')

  // Tab 导航（HTML 表）：内容起点；首格 Shift+Tab 停在原地；末格 Tab → add
  assert.equal(tableNav(merged, atText('a'), 1), atText('b'))
  assert.equal(tableNav(merged, atText('b'), -1), atText('a'))
  assert.equal(tableNav(merged, atText('a'), -1), null)
  assert.equal(tableNav(merged, atText('6'), 1), 'add')

  // 加行：列数正确（3），在 </tbody> 前，不追加字面 Markdown
  const added = tableAddRow(merged)
  assert.ok(added.includes('<tr><td></td><td></td><td></td></tr>'))
  assert.equal(added.includes('|  |'), false)
  assert.ok(added.indexOf('<tr><td></td><td></td><td></td></tr>') < added.indexOf('</tbody>'))
  assert.equal(tableRowCount(added), 4)
  const newRow = tableRowCount(added) - 1
  let caret = tableCellStart(added, newRow, 0)
  assert.ok(caret != null, 'new HTML row first cell caret exists')
  assert.ok(caret <= added.lastIndexOf('</tr>'))
  const typed = typeAt(added, caret, 'x')
  assert.ok(typed.includes('<tr><td>x</td><td></td><td></td></tr>'), 'typing stays in first new td')
  assert.equal(tableRowCount(typed), 4)

  // 右侧加列（HTML 表）：点击 a（视觉列 0）→ 边界 1；各行的格按视觉列对齐
  const ins = tableInsertColAt(merged, 0)
  assert.ok(ins.includes('<th rowspan="2">a<br>1</th><th></th><th>b</th><th>c</th>'), 'header new th after col 0')
  assert.ok(ins.includes('<tr><td></td><td>2</td><td>3</td></tr>'), 'covered-row new cell starts before col1 cell')
  assert.ok(ins.includes('<tr><td>4</td><td></td><td>5</td><td>6</td></tr>'), 'data row new cell after col 0')
  assert.equal((ins.match(/<tr\b/g) ?? []).length, 3)
  const insCaret = tableCellStart(ins, 0, 1)
  assert.ok(insCaret != null, 'new HTML column cell caret exists')
  const insTyped = typeAt(ins, insCaret, 'h')
  assert.ok(insTyped.includes('<th rowspan="2">a<br>1</th><th>h</th><th>b</th><th>c</th>'))
  // 点击 b（视觉列 1）→ 边界 2
  const ins2 = tableInsertColAt(merged, 1)
  assert.ok(ins2.includes('<th rowspan="2">a<br>1</th><th>b</th><th></th><th>c</th>'))
  assert.ok(ins2.includes('<tr><td>2</td><td></td><td>3</td></tr>'))
  assert.ok(ins2.includes('<tr><td>4</td><td>5</td><td></td><td>6</td></tr>'))

  // 删除行：删掉被 rowspan 覆盖的那行时，上方 rowspan 收缩，余下数据不错位
  const del = tableDeleteRowAt(merged, 1)
  assert.equal((del.match(/<tr\b/g) ?? []).length, 2)
  assert.equal(del.includes('rowspan'), false, 'deleting a spanned row shrinks the rowspan above')
  assert.ok(del.includes('<th>a<br>1</th>'), 'shrinking a span preserves the merged contents')
  assert.ok(del.includes('<tr><td>4</td><td>5</td><td>6</td></tr>'))
  assert.equal(tableCellStart(del, 1, 0), del.indexOf('>4<') + 1, 'row below realigns to col 0')
  assert.equal(tableRowCount(del), 2)
  // 表头行不删
  assert.equal(tableDeleteRowAt(merged, 0), merged)
  assert.equal(tableDeleteRow(merged, atText('2')), del.replace('', ''), 'caret-based HTML row delete matches by row')
  assert.equal(tableDeleteRow(merged, atText('a')), merged, 'HTML header row not deleted')

  // 对齐 / 再合并：安全 no-op（菜单里隐藏）
  assert.equal(tableAlign(merged, 'center'), merged)
  assert.equal(tableMerge(merged, 0, 0, 1, 1), merged)

  // 列宽：HTML 表设置后仍然可加行/读取/幂等
  const sizedMerged = tableSetColWidth(tableSetColWidth(merged, 0, 180), 2, 220)
  assert.deepEqual(tableColWidths(sizedMerged), [180, 0, 220])
  assert.ok(sizedMerged.includes('<colgroup><col style="width:180px"><col><col style="width:220px"></colgroup>'))
  assert.equal((sizedMerged.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  const sizedAdded = tableAddRow(sizedMerged)
  assert.ok(sizedAdded.includes('<tr><td></td><td></td><td></td></tr>'))
  assert.ok(sizedAdded.endsWith('<!-- mo-cols: 180,0,220 -->'))
  assert.equal(tableRowCount(sizedAdded), 4)
  // 删行后列宽状态仍在
  const sizedDel = tableDeleteRowAt(sizedMerged, 1)
  assert.deepEqual(tableColWidths(sizedDel), [180, 0, 220])
  assert.ok(sizedDel.includes('<colgroup>') && sizedDel.endsWith('<!-- mo-cols: 180,0,220 -->'))
}
{
  // 合并数据行覆盖到表末（B-15 原例）：不产生空 <tr></tr>，仍可再加行
  const lastTwo = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
  const merged = tableMerge(lastTwo, 1, 0, 2, 1)
  assert.equal(merged.includes('<tr></tr>'), false)
  assert.ok(merged.includes('<td colspan="2">1<br>2<br>3<br>4</td>'))
  const added = tableAddRow(merged)
  assert.ok(added.includes('<tr><td></td><td></td></tr>'))
  assert.equal(tableRowCount(added), 3)
  const caret = tableCellStart(added, 2, 0)
  assert.ok(caret != null)
  assert.ok(typeAt(added, caret, 'y').includes('<td>y</td><td></td>'))
}

// ---------------------------------------------------------------------------
// 5) 既有 tableCellOffset 兼容（p2-editor 仍断言“结构格起点”）
// ---------------------------------------------------------------------------
{
  const plain = 'a | b | c\n--- | --- | ---\n1 | 2 | 3\n4 | 5 | 6'
  assert.equal(tableCellOffset(plain, 0, 1), 3)
  assert.equal(tableCellOffset(plain, 44, 1), 'add')
  assert.equal(tableCellOffset(plain, 4, -1), 0)
}

// ---------------------------------------------------------------------------
// 6) main.ts 接线守卫（UX-09 重渲染重绑、右键保留选区、Timing/caret、菜单降级）
// ---------------------------------------------------------------------------
{
  const main = appSource()
  const between = (src: string, a: string, b: string): string => {
    const i = src.indexOf(a)
    assert.ok(i >= 0, `missing anchor: ${a}`)
    const j = src.indexOf(b, i)
    assert.ok(j > i, `missing anchor: ${b}`)
    return src.slice(i, j)
  }
  // 重渲染后重绑：按实际 <table> 元素身份（WeakSet），不再在 .blk 上留 dataset.tableWired 早退
  assert.ok(/const wiredTables = new WeakSet<HTMLTableElement>\(\)/.test(main), 'table wiring must use WeakSet identity')
  const dom = readFileSync(new URL('../src/table-dom.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const wire = modules('editor/tables')
  assert.equal(/dataset\.tableWired/.test(wire), false, 'no stale tableWired flag on block element')
  assert.ok(/wiredTables\.has\(table\)/.test(wire) && /wiredTables\.add\(table\)/.test(wire))
  assert.ok(/if \(tableState\.cellRange && !tableState\.cellRange\.table\.isConnected\) tableState\.cellRange = null/.test(wire), 'stale range cleared after rerender')
  // 右键 pointerdown 不清框选；左键/Shift 左键才改 cellRange
  assert.ok(/if \(e\.button !== 0\) return/.test(wire), 'right-button pointerdown must not reset cell selection')
  assert.ok(/cellRange\?\.table === table/.test(wire), 'cellRange keyed by actual table identity')
  // 挂载：Markdown 表和合并后的 HTML 表都加宽/接线
  assert.ok(/isTable\(src\) \|\| isHtmlTable\(src\)/.test(main), 'onMount must wire both md and HTML tables')
  assert.ok(/wireTable\(el, i, src\)/.test(main))
  // 切换标签/文档时清空选区
  assert.ok(/clearCellRange\(\)/.test(functionSource('documents/tabs', 'gotoTab')), 'gotoTab must clear cellRange')
  assert.ok(/clearCellRange\(\)/.test(functionSource('editor/activation', 'activateBlock')), 'activating another block clears stale range')
  // Tab：统一 tableNav（内容起点），末格加行后 caret 回调落到新行首格；首格 Shift+Tab 返回 true 吞键
  const tab = functionSource('editor/tables', 'handleTableTab')
  assert.ok(tab.includes('const src = ta.value') && tab.includes('proxy.setValue(next, first)'), 'use live input while Tab is pending')
  assert.ok(/tableNav\(src, pos, shift \? -1 : 1\)/.test(tab), 'handleTableTab uses tableNav')
  assert.ok(/tableTargetAt\(src, pos\)/.test(tab), 'handleTableTab resolves target table (multi/nested)')
  assert.ok(/tableAddRow\(src, ti\)/.test(tab) && /tableCellStartAtIndex\(next, tableRowCount\(next, ti\) - 1, 0, ti\)/.test(tab), 'add-row Tab puts caret in target table new row first cell')
  assert.ok(/return true\s*\}$/.test(tab), 'first-cell Shift+Tab path returns true (preventDefault, stay in editor)')
  // mutateBlock caret 回调：编辑落地后设置光标并定位代理选区
  const mutate = functionSource('editor/tables', 'mutateBlock')
  assert.ok(/caret\?: \(next: string\) => number \| null/.test(mutate), 'mutateBlock accepts caret callback')
  assert.ok(/placeProxySel\(editorState\.activeRaw, at, at\)/.test(mutate), 'mutateBlock places caret after edit')
  // 右键：未选区重置为当前格、选区内保留（且 Shift 可扩选）
  const ctx = modules('editor/input')
  assert.ok(/cellRange\.table === table/.test(ctx) && /clearCellRange\(\)/.test(ctx), 'contextmenu preserves/resets cell range')
  assert.ok(/cellRange = \{ index, table, r0: hit\.r, c0: hit\.c, r1: hit\.r, c1: hit\.c \}/.test(ctx), 'unselected right-click resets to current cell')
  // 菜单：HTML 表隐藏对齐/合并；加行/插列/删行都带 caret 回调
  const menu = functionSource('editor/context-menu', 'showEditorContextMenu')
  assert.ok(/if \(!htmlTable\) \{/.test(menu), 'HTML table hides md-only align/merge entries')
  assert.ok(/!htmlTable &&\s*\n\s*tableState\.cellRange/.test(menu), 'merge entry hidden for HTML table')
  assert.ok(/tableInsertColAt\(src, clickedCol/.test(menu) && /tableDeleteRowAt\(src, clickedRow/.test(menu), 'menu uses clicked row/col')
  assert.ok(/tableCellStartAtIndex\(/.test(menu), 'menu caret target uses cell-index helper')
  // F-09：插列 caret 按调整后的视觉列定位新格（colspan 内部会挪到跨列格之后），不再用 clickedCellIndex+1。
  assert.ok(/tableInsertColTarget\(next, clickedCol/.test(menu), 'insert-col caret uses tableInsertColTarget')
  assert.ok(/tableCellStart\(next, Math\.max\(0, clickedRow\), target, tableIndex\)/.test(menu), 'insert-col caret targets visual column of target table')
  assert.equal(/clickedCellIndex/.test(menu), false, 'no stale child-index caret')
  // F-06/F-12/只读：wireTable 只在只读/非表块早退；容器/多表/嵌套逐表接线；菜单只对真正不支持的 table 提示。
  assert.ok(/if \(readOnly \|\| \(!isTable\(src\) && !isHtmlTable\(src\)\)\) return/.test(wire), 'wireTable guards readOnly and non-table blocks')
  assert.ok(/htmlTableInfos\(src\)/.test(wire) && /tables\.forEach\(\(table, tableIndex\) => \{/.test(wire), 'wireTable wires every table (multi/nested)')
  assert.ok(/wireOneTable\(index, table, tableIndex, src\)/.test(wire), 'per-table wiring passes target table index')
  assert.ok(/dataset\.tableIndex = String\(tableIndex\)/.test(wire), 'each table records its own tableIndex')
  assert.ok(/cell\.closest\('table'\) !== table/.test(dom), 'cellAt rejects cells belonging to nested tables')
  assert.ok(/export function cellAt\(/.test(dom) && /export function tableCellGridPos\(/.test(dom), 'cellAt/grid pos exported for tests')
  assert.ok(/grip\.addEventListener\('pointerdown', \(e\) => \{\s*\n\s*if \(readOnly\) return/.test(wire), 'col-resize drag ignored in readOnly')
  assert.ok(/table\.addEventListener\('pointerdown', \(e\) => \{\s*\n\s*if \(readOnly\) return/.test(wire), 'cellRange pointerdown ignored in readOnly')
  assert.ok(/table\.addEventListener\('pointerover', \(e\) => \{\s*\n\s*if \(readOnly \|\|/.test(wire), 'cellRange hover ignored in readOnly')
  assert.ok(/\bannotateHtmlTables,/.test(main), 'container/raw HTML cells get data-src annotation (from table-dom)')
  assert.ok(/export function annotateHtmlTables\(/.test(dom), 'table-dom annotates raw HTML table cells')
  const onTableMount = between(main, "if (el.querySelector('table') &&", 'wireDocAnchors(el)')
  assert.match(onTableMount, /annotateHtmlTables\(el, src\)[\s\S]*applyTableWidths\(el, src\)[\s\S]*wireTable\(el, i, src\)/, 'onMount annotates raw HTML tables and applies widths before wiring')
  assert.ok(/blockSrc = index === editorState\.activeBlock \? editorState\.activeRaw : ''/.test(menu), 'menu validates clicked block source is a table block')
  assert.ok(/!isTable\(blockSrc\) && !isHtmlTable\(blockSrc\)/.test(menu), 'menu rejects only non-table blocks (e.g. table inside div)')
  assert.ok(/该表格暂不支持编辑/.test(menu), 'menu shows hint only for truly unsupported table blocks')
  assert.equal(/引用\/列表内的表格暂不支持表格操作/.test(menu), false, 'container/nested tables are fully supported (no unsupported hint)')
  assert.ok(/const tableIndex = Math\.max\(0, domTables\.indexOf\(table\)\)/.test(menu), 'menu resolves target table by clicked table DOM index')
  assert.ok(/tableAddRow\(src, tableIndex\)/.test(menu) && /tableInsertColAt\(src, clickedCol >= 0 \? clickedCol : 0, tableIndex\)/.test(menu), 'menu passes target table index to addRow/insertCol')
  assert.ok(/tableInsertColTarget\(next, clickedCol >= 0 \? clickedCol : 0, tableIndex\)/.test(menu), 'insert-col caret uses target table index')
  assert.ok(/tableCellStart\(next, Math\.max\(0, clickedRow\), target, tableIndex\)/.test(menu), 'insert-col caret targets target table visual column')
  assert.ok(/tableDeleteRowAt\(src, clickedRow, tableIndex\)/.test(menu) && /tableRowCount\(next, tableIndex\) - 1\)\),\s*0,\s*tableIndex,?\s*\)/.test(menu), 'delete-row caret uses target table')
  assert.ok(/tableMerge\(src, range\.r0, range\.c0, range\.r1, range\.c1, tableIndex\)/.test(menu), 'merge passes target table index')
  assert.ok(/else if \(readOnly\)/.test(menu), 'menu has readOnly branch')
  assert.ok(/只读模式：不能修改表格/.test(menu), 'menu shows readOnly hint')
  assert.ok(/const tableEditable =\s*!!table && !readOnly && \(isTable\(editorState\.activeRaw\) \|\| isHtmlTable\(editorState\.activeRaw\)\)/.test(ctx), 'contextmenu only paints/ranges editable tables')
  const ro = modules('editor/modes')
  assert.ok(/content\.querySelectorAll\('\.col-resize'\)\.forEach\(\(n\) => n\.remove\(\)\)/.test(ro), 'readOnly toggle removes col handles')
  assert.ok(/void editorState\.v\?\.refreshMounted\(\)/.test(ro), 'leaving readOnly re-wires mounted tables')
  assert.ok(/if \(readOnly\) return Promise\.resolve\(\)/.test(mutate), 'mutateBlock refuses edits in readOnly')
  // 宽度：HTML 表按各自 colgroup / 单表表尾注释设宽（支持容器/多表/嵌套）；高亮按目标表位置标 md-cell
  const widths = between(dom, 'export function applyTableWidths(', '/** 点击格在视觉网格中')
  assert.ok(/htmlTableInfos\(src\)/.test(widths) && /tableColWidths\(src, ti\)/.test(widths), 'applyTableWidths resolves per-table widths')
  assert.ok(/tagName === 'COLGROUP'/.test(widths), 'applyTableWidths reads only the table own colgroup (nested safe)')
  assert.ok(/\[\.\.\.table\.rows\]\.forEach/.test(widths), 'applyTableWidths fallback applies to direct rows only')
  const paint = modules('editor/tables').split('function paintTableCell(')[1]
  assert.ok(/isHtmlTable\(editorState\.activeRaw\)/.test(paint) && /tableCaretCell\(editorState\.activeRaw, editorState\.caretRaw, ti\)/.test(paint), 'paintTableCell supports merged/nested HTML table with target table index')
  assert.ok(/blk\.querySelectorAll\('table'\)\[ti\]/.test(paint), 'paintTableCell uses target table element')
  assert.ok(/tableDataIndex\(editorState\.activeRaw, editorState\.caretRaw, ti\)/.test(paint), 'paintTableCell uses target table index for md cells too')
  const enter = functionSource('editor/keyboard', 'applyTableEnter')
  assert.ok(enter.includes('const src = proxy.ta.value') && /tableDataIndex\(src, at\)/.test(enter) && /htmlTableInfos\(src\)/.test(enter), 'applyTableEnter handles md + HTML cells in containers/nested tables')
  assert.ok(/<br>/.test(enter) && /return insideTable/.test(enter), 'applyTableEnter inserts <br> in cells and swallows structural lines')
}

console.log('table-deep ok')


// 新 bug：跨 thead→tbody 的 rowspan 在 Chrome 不会跨行组；触及表头且 rowspan 进入数据行时改单 tbody。
{
  const md = '| 姓名 | 数值 | 备注 |\n| --- | --- | --- |\n| 甲 | 1 | 第一行 |\n| 乙 | 2 | 第二行 |'
  const m = tableMerge(md, 0, 0, 1, 1)
  assert.ok(m.includes('<tbody>') && !m.includes('<thead>'), 'cross-header merge must use a single tbody')
  assert.ok(m.includes('<th colspan="2" rowspan="2">'), 'header cell keeps th + spans')
  const hOnly = tableMerge(md, 0, 0, 0, 1)
  assert.ok(hOnly.includes('<thead>') && hOnly.includes('<tbody>'), 'header-only colspan still uses thead/tbody')
  const bodyOnly = tableMerge(md, 1, 0, 2, 1)
  assert.ok(bodyOnly.includes('<thead>') && bodyOnly.includes('<tbody>'), 'body-row merge still uses thead/tbody')
  // 单 tbody 里 <th> 仍是首行；后续 HTML 表操作（加行/插列/删行/列宽）仍可用
  const added = tableAddRow(m)
  assert.ok((added.match(/<tr>/g) || []).length === 4, 'add row after single-section merge')
  assert.ok(added.includes('<tr><td></td><td></td><td></td></tr>'), 'new row has full td count')
}

// ---- 第二轮深挖表格回归（F-02/03/04/05/07/08） ----
{
  // F-02：1~2 个 `-` 的合法 GFM 分隔行
  const short = '| a | b |\n| - | - |\n| 1 | 2 |'
  assert.equal(isTable(short), true)
  assert.equal(tableRowCount(short), 2)
  assert.ok(tableAddRow(short).endsWith('|  |  |'))
  assert.equal(tableDeleteRowAt(short, 1), '| a | b |\n| - | - |')
  assert.equal(tableNav(short, short.indexOf('1'), 1), short.indexOf('2'))
  assert.ok(tableMerge(short, 1, 0, 1, 1).startsWith('<table>'))
  assert.equal(isTable('| - | - |'), false, 'delimiter alone is not a table')

  // F-03：数据行全是 --- 时不是分隔行（只有表头后的第 2 个表格行才是）
  const dash = '| a | b |\n| --- | --- |\n| --- | --- |\n| 3 | 4 |'
  assert.equal(tableRowCount(dash), 3)
  const dashData = dash.lastIndexOf('--- | ---')
  assert.equal(tableCellStart(dash, 1, 0), dashData)
  assert.equal(tableNav(dash, dash.indexOf('3'), 1), dash.indexOf('4'))
  assert.equal(tableDeleteRowAt(dash, 2), '| a | b |\n| --- | --- |\n| --- | --- |')
  const dm = tableMerge(dash, 1, 0, 2, 1)
  assert.ok(dm.includes('colspan="2"') && dm.includes('>---<'), dm)

  // F-04：无首尾竖线表加行仍保持一行合法表格行
  const bl = 'a | b\n--- | ---\n1 | 2'
  const blAdded = tableAddRow(bl)
  assert.equal(blAdded.split('\n').at(-1), '|  |  |')
  assert.equal(isTable(blAdded), true)

  // F-05：CRLF 删末行不留下孤立 \r / 多空行
  const crlf = '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n'
  assert.equal(tableDeleteRowAt(crlf, 1), '| a | b |\r\n| --- | --- |\r\n')
  assert.ok(!tableDeleteRowAt(crlf, 1).includes('\r\r'))

  // F-07：删除拥有 rowspan 的数据行 → 下方被覆盖行在对应列补空 td，不再左移
  const rs = '<table>\n<thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>\n<tbody>\n<tr><td rowspan="2">X</td><td>1</td><td>2</td></tr>\n<tr><td>3</td><td>4</td></tr>\n</tbody>\n</table>'
  const rsDel = tableDeleteRowAt(rs, 1)
  assert.ok(rsDel.includes('<tr><td></td><td>3</td><td>4</td></tr>'), rsDel)
  assert.ok(!rsDel.includes('rowspan="2"'))
  assert.equal((rsDel.match(/<tr>/g) || []).length, 2)

  // F-08：HTML 表插列同步 colgroup/注释（无 colspan，boundary=1）；Markdown 表插列同步宽度数组
  const hm = '<table>\n<colgroup><col><col style="width:180px"><col></colgroup>\n<thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>\n<tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody>\n</table>\n<!-- mo-cols: 0,180,0 -->'
  const hi = tableInsertColAt(hm, 0)
  assert.equal((hi.match(/<col\b/g) || []).length, 4, hi.slice(0, 120))
  assert.ok(hi.includes('<colgroup><col><col><col style="width:180px"><col></colgroup>'), hi.slice(0, 160))
  assert.deepEqual(tableColWidths(hi), [0, 0, 180, 0])
  const mdW = tableSetColWidth('| a | b |\n| --- | --- |\n| 1 | 2 |', 1, 180)
  const mdIns = tableInsertColAt(mdW, 0)
  assert.deepEqual(tableColWidths(mdIns), [0, 0, 180])
  assert.ok(mdIns.includes('| a |  | b |\n| --- | --- | --- |'), mdIns)
  assert.ok(mdIns.endsWith('\n<!-- mo-cols: 0,0,180 -->'), mdIns)
  console.log('table-round2 ok')
}

// ---- 第三轮修复回归：F-06 / F-09 / F-10 / F-11 / F-12 ----
{
  // F-06：引用/列表内 Markdown 表完整支持：识别、偏移、Tab、加行/插列/对齐/删行/列宽注释/合并都保留容器前缀。
  const quote = '> | a | b |\n> | --- | --- |\n> | 1 | 2 |'
  const list = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |'
  const ordered = '1. | a | b |\n   | --- | --- |\n   | 1 | 2 |'
  const nestedQuote = '> > | a | b |\n> > | --- | --- |\n> > | 1 | 2 |'
  const nestedList = '- - | a | b |\n    | --- | --- |\n    | 1 | 2 |'
  const quoteList = '> - | a | b |\n>   | --- | --- |\n>   | 1 | 2 |'
  const variants: [string, string, string, string][] = [
    ['quote', quote, '> ', '> '],
    ['list', list, '- ', '  '],
    ['ordered', ordered, '1. ', '   '],
    ['nestedQuote', nestedQuote, '> > ', '> > '],
    ['nestedList', nestedList, '- - ', '    '],
    ['quoteList', quoteList, '> - ', '>   '],
  ]
  for (const [name, src, first, cont] of variants) {
    assert.equal(isTable(src), true, `${name}: isTable`)
    assert.equal(isHtmlTable(src), false, `${name}: not HTML table`)
    assert.equal(tableRowCount(src), 2, `${name}: header + 1 data row`)
    const a = src.indexOf('| a |') + 2
    const b = src.indexOf('| b |') + 2
    const one = src.indexOf('| 1 |') + 2
    const two = src.indexOf('| 2 |') + 2
    assert.equal(tableCellStart(src, 0, 0), a, `${name}: cell(0,0) content start`)
    assert.equal(tableCellStart(src, 0, 1), b, `${name}: cell(0,1) content start`)
    assert.equal(tableCellStart(src, 1, 0), one, `${name}: cell(1,0) content start`)
    assert.equal(tableCellStart(src, 1, 1), two, `${name}: cell(1,1) content start`)
    assert.equal(tableCellStartAtIndex(src, 1, 0), one, `${name}: cell index start`)
    assert.equal(tableDataIndex(src, one), 2, `${name}: data index counts header cells`)
    assert.equal(tableColIndex(src, b), 1, `${name}: visual col`)
    assert.deepEqual(tableCaretCell(src, two), { row: 1, cell: 1 }, `${name}: caret cell`)
    assert.equal(tableNav(src, a, 1), b, `${name}: Tab right`)
    assert.equal(tableNav(src, b, -1), a, `${name}: Shift+Tab left`)
    assert.equal(tableNav(src, two, 1), 'add', `${name}: last cell Tab adds row`)
    assert.equal(tableNav(src, a, -1), null, `${name}: first cell Shift+Tab stays`)
    // 光标落在容器前缀/内容起点外时按最近的格导航
    assert.equal(tableNav(src, one, 1), two)
    // Tab 落点：内容起点再输入字符仍在目标格内（B → 行 1 格 0 → 行 1 格 1）
    assert.equal(tableNav(src, b, 1), one, `${name}: Tab from header last cell goes to next row first cell`)
    const typed = typeAt(src, tableNav(src, one, 1) as number, 'X')
    assert.ok(typed.split('\n')[2] === `${cont}| 1 | X2 |`, `${name}: typed char in cell 1 of row 1: ${JSON.stringify(typed.split('\n')[2])}`)

    // 加一行：新行用续行缩进（列表 marker 不重复）
    const added = tableAddRow(src)
    assert.equal(added, `${src}\n${cont}|  |  |`, `${name}: addRow`)
    assert.equal(tableRowCount(added), 3, `${name}: addRow row count`)
    assert.equal(tableCellStart(added, 2, 0), added.lastIndexOf('|  |  |') + 3, `${name}: new row caret points just before the empty cell end`)

    // 右侧插列：每行保留自己的容器前缀；首行 marker 保留、续行缩进保留
    const ins = tableInsertColAt(src, 0)
    assert.equal(
      ins,
      [`${first}| a |  | b |`, `${cont}| --- | --- | --- |`, `${cont}| 1 |  | 2 |`].join('\n'),
      `${name}: insertColAt(0)`,
    )
    assert.equal(isTable(ins), true, `${name}: inserted table still detected`)
    // 插列后 Tab 能到新空列、再输入落在新格
    const newCell = tableCellStart(ins, 1, 1)
    assert.ok(newCell != null, `${name}: new col cell`)
    assert.equal(typeAt(ins, newCell, 'N').split('\n')[2], `${cont}| 1 |  N| 2 |`, `${name}: typed into new col (empty cell caret is before trailing pipe)`)

    // 删数据行：整行（含前缀）删除，不留 `>`/缩进空行
    assert.equal(tableDeleteRowAt(src, 1), `${first}| a | b |\n${cont}| --- | --- |`, `${name}: deleteRowAt(1)`)
    assert.equal(tableDeleteRow(src, one), `${first}| a | b |\n${cont}| --- | --- |`, `${name}: deleteRow(caret)`)
    assert.equal(tableDeleteRowAt(src, 0), src, `${name}: header not deleted`)

    // 对齐：只改分隔行内容，前缀不动
    assert.equal(
      tableAlign(src, 'center'),
      [`${first}| a | b |`, `${cont}| :---: | :---: |`, `${cont}| 1 | 2 |`].join('\n'),
      `${name}: align center`,
    )
    assert.equal(
      tableAlign(src, 'left'),
      [`${first}| a | b |`, `${cont}| --- | --- |`, `${cont}| 1 | 2 |`].join('\n'),
      `${name}: align left`,
    )

    // 列宽注释：写在容器内（续行前缀），可读回；不产生容器外幽灵
    const sized = tableSetColWidth(src, 1, 200)
    assert.equal(sized, `${src}\n${cont}<!-- mo-cols: 0,200 -->`, `${name}: setColWidth comment prefix`)
    assert.deepEqual(tableColWidths(sized), [0, 200], `${name}: widths read back`)
    const addedSized = tableAddRow(sized)
    assert.equal(addedSized, `${src}\n${cont}|  |  |\n${cont}<!-- mo-cols: 0,200 -->`, `${name}: addRow keeps comment after new row`)
    const insSized = tableInsertColAt(sized, 0)
    assert.deepEqual(tableColWidths(insSized), [0, 0, 200], `${name}: insertCol shifts widths (F-08)`)
    assert.ok(insSized.endsWith(`${cont}<!-- mo-cols: 0,0,200 -->`), `${name}: shifted comment stays in container`)
    assert.equal(tableSetColWidth(sized, 1, 200), sized, `${name}: setColWidth idempotent`)

    // tableMerge：合并后仍是容器内 raw HTML 表（每行带前缀；列表首行保留 marker）
    const merged = tableMerge(src, 1, 0, 1, 0)
    assert.equal(isHtmlTable(merged), true, `${name}: merged is container HTML table`)
    assert.equal(isTable(merged), false, `${name}: merged no longer md table`)
    assert.ok(merged.startsWith(`${first}<table>\n${cont}<thead>`), `${name}: merged first line keeps container prefix`)
    assert.ok(merged.includes(`${cont}<tr><th>a</th><th>b</th></tr>`), `${name}: merged header line prefixed`)
    assert.ok(merged.includes(`${cont}<tbody>\n${cont}<tr><td>1</td><td>2</td></tr>\n${cont}</tbody>`), `${name}: merged body prefixed`)
    assert.ok(merged.endsWith(`${cont}</table>`), `${name}: merged closing tag prefixed`)
    assert.equal(tableRowCount(merged), 2, `${name}: merged row count`)
    // 合并后再加行/插列/删行/列宽：仍留在容器内
    const mAdded = tableAddRow(merged)
    assert.equal(mAdded, merged.replace(`${cont}</tbody>`, `${cont}<tr><td></td><td></td></tr></tbody>`), `${name}: container HTML addRow inserts inline inside tbody`)
    assert.equal(mAdded.split('\n').length, merged.split('\n').length, `${name}: inline insert keeps container line count`)
    assert.equal(tableRowCount(mAdded), 3, `${name}: merged addRow row count`)
    const mc = tableCellStart(mAdded, 2, 0)
    assert.ok(mc != null, `${name}: merged new row caret`)
    assert.ok(typeAt(mAdded, mc, 'z').includes('<tr><td>z</td><td></td></tr>'), `${name}: typing in new merged row cell`)
    const mIns = tableInsertColAt(merged, 0)
    assert.equal(tableRowCount(mIns), 2, `${name}: merged insertCol keeps rows`)
    assert.ok(mIns.includes('<th>a</th><th></th><th>b</th>'), `${name}: merged insertCol header`)
    assert.ok(mIns.includes('<tr><td>1</td><td></td><td>2</td></tr>'), `${name}: merged insertCol body`)
    assert.equal(tableRowCount(mIns), 2, `${name}: merged insertCol row count`)
    assert.ok(mIns.startsWith(`${first}<table>`), `${name}: merged insertCol keeps first prefix`)
    const mSized = tableSetColWidth(mAdded, 1, 180)
    assert.deepEqual(tableColWidths(mSized), [0, 180], `${name}: merged widths read from tail comment`)
    assert.ok(mSized.endsWith(`${cont}<!-- mo-cols: 0,180 -->`), `${name}: merged comment stays inside container`)
    assert.ok(mSized.includes(`${cont}<colgroup><col><col style="width:180px"></colgroup>`) || mSized.includes('<table><colgroup><col><col style="width:180px"></colgroup>'), `${name}: merged colgroup written with prefix`)
    assert.equal(tableAlign(merged, 'center'), merged, `${name}: align no-op on HTML`)
    // 列宽 + 合并：colgroup 与注释都留在容器
    const sizedSrc = tableSetColWidth(src, 0, 150)
    const mergedSized = tableMerge(sizedSrc, 1, 0, 1, 0)
    assert.deepEqual(tableColWidths(mergedSized), [150, 0], `${name}: widths survive merge in container`)
    assert.ok(mergedSized.includes('<colgroup><col style="width:150px"><col></colgroup>'), `${name}: colgroup from widths`)
    assert.ok(mergedSized.endsWith(`${cont}<!-- mo-cols: 150,0 -->`), `${name}: merged width comment in container`)
    assert.equal(tableAddRow(mergedSized), mergedSized.replace(`${cont}</tbody>`, `${cont}<tr><td></td><td></td></tr></tbody>`), `${name}: addRow on merged container keeps comment/prefix`)
  }
}
{
  // F-06：引用/列表内 HTML 表（手写/合并后）：解析、偏移、加行/列/删行/列宽都保留前缀；对齐/合并安全 no-op。
  const qh = '> <table>\n> <thead><tr><th>A</th><th>B</th></tr></thead>\n> <tbody><tr><td>1</td><td>2</td></tr></tbody>\n> </table>\n> <!-- mo-cols: 150,80 -->'
  const lh = '- <table>\n  <thead><tr><th>A</th><th>B</th></tr></thead>\n  <tbody><tr><td>1</td><td>2</td></tr></tbody>\n  </table>\n  <!-- mo-cols: 150,80 -->'
  for (const [name, src, cont] of [
    ['quoteHtml', qh, '> '],
    ['listHtml', lh, '  '],
  ] as const) {
    assert.equal(isHtmlTable(src), true, `${name}: isHtmlTable`)
    assert.equal(isTable(src), false, `${name}: not md table`)
    const infos = htmlTableInfos(src)
    assert.equal(infos.length, 1, `${name}: one table`)
    assert.equal(infos[0]!.container, true, `${name}: marked container`)
    assert.equal(infos[0]!.rows.length, 2, `${name}: parsed direct rows`)
    assert.equal(tableRowCount(src), 2, `${name}: row count`)
    assert.equal(tableRowCount(src, 1), 0, `${name}: missing target table returns 0`)
    const a = src.indexOf('>A</th>') + 1
    const b = src.indexOf('>B</th>') + 1
    const one = src.indexOf('>1</td>') + 1
    const two = src.indexOf('>2</td>') + 1
    assert.equal(tableCellStart(src, 0, 0), a, `${name}: cell(0,0)`)
    assert.equal(tableCellStart(src, 0, 1), b, `${name}: cell(0,1)`)
    assert.equal(tableCellStart(src, 1, 0), one, `${name}: cell(1,0)`)
    assert.equal(tableCellStartAtIndex(src, 1, 1), two, `${name}: at index`)
    assert.equal(tableDataIndex(src, two), 3, `${name}: data index`)
    assert.equal(tableColIndex(src, b), 1, `${name}: col index`)
    assert.deepEqual(tableCaretCell(src, one), { row: 1, cell: 0 }, `${name}: caret cell`)
    assert.equal(tableNav(src, a, 1), b, `${name}: Tab right`)
    assert.equal(tableNav(src, b, -1), a, `${name}: Shift+Tab left`)
    assert.equal(tableNav(src, two, 1), 'add', `${name}: last cell Tab adds row`)
    assert.equal(tableNav(src, a, -1), null, `${name}: first cell stays`)
    assert.deepEqual(tableColWidths(src), [150, 80], `${name}: comment widths read`)

    // 加行：内联插在 </tbody> 前（不破坏容器前缀；不落到内表/容器外）
    const added = tableAddRow(src)
    assert.ok(added.includes(`<tbody><tr><td>1</td><td>2</td></tr><tr><td></td><td></td></tr></tbody>`), `${name}: addRow inline in tbody`)
    assert.equal(tableRowCount(added), 3, `${name}: row count after addRow`)
    assert.equal((added.match(/<!--\s*mo-cols:/g) ?? []).length, 1, `${name}: single comment kept`)
    assert.ok(added.endsWith(`${cont}<!-- mo-cols: 150,80 -->`), `${name}: comment prefix kept`)
    const nc = tableCellStart(added, 2, 0)
    assert.ok(nc != null, `${name}: new row first cell`)
    assert.ok(typeAt(added, nc, 'x').includes('<tr><td>x</td><td></td></tr>'), `${name}: typing in new HTML row cell`)
    assert.equal(tableCellStart(added, 2, 0), added.indexOf('<tr><td></td><td></td></tr>') + 8, `${name}: new HTML row first cell`)
    assert.equal(tableCellStart(added, 2, 1), added.indexOf('<tr><td></td><td></td></tr>') + 17, `${name}: new HTML row second cell`)

    // 插列：只改目标表行；新空列宽度 0、原宽度右移；注释前缀保留
    const ins = tableInsertColAt(src, 0)
    assert.ok(ins.includes('<thead><tr><th>A</th><th></th><th>B</th></tr></thead>'), `${name}: insertCol header`)
    assert.ok(ins.includes('<tbody><tr><td>1</td><td></td><td>2</td></tr></tbody>'), `${name}: insertCol body`)
    assert.deepEqual(tableColWidths(ins), [150, 0, 80], `${name}: insertCol shifts widths`)
    assert.ok(ins.endsWith(`${cont}<!-- mo-cols: 150,0,80 -->`), `${name}: insertCol comment in container`)
    const insCell = tableCellStart(ins, 1, 1)
    assert.ok(insCell != null && typeAt(ins, insCell, 'q').includes('<td>1</td><td>q</td><td>2</td>'), `${name}: type into new HTML col`)
    assert.equal(tableInsertColTarget(src, 0), 1, `${name}: insert col target`)

    // 删除数据行：整行结构保留在容器内
    const del = tableDeleteRowAt(src, 1)
    assert.ok(del.includes('<tbody></tbody>'), `${name}: row removed`)
    assert.equal(tableRowCount(del), 1, `${name}: row count after delete`)
    assert.ok(del.endsWith(`${cont}<!-- mo-cols: 150,80 -->`), `${name}: delete keeps comment`)
    assert.equal(tableDeleteRow(src, one), del, `${name}: caret-based delete matches`)
    assert.equal(tableDeleteRowAt(src, 0), src, `${name}: header protected`)

    // 列宽：更新 colgroup + 表尾注释；幂等；容器前缀保留
    const sized = tableSetColWidth(src, 1, 200)
    assert.ok(sized.includes('<table><colgroup><col style="width:150px"><col style="width:200px"></colgroup>'), `${name}: colgroup written after <table>`)
    assert.deepEqual(tableColWidths(sized), [150, 200], `${name}: widths updated`)
    assert.ok(sized.endsWith(`${cont}<!-- mo-cols: 150,200 -->`), `${name}: width comment prefixed`)
    assert.equal(tableSetColWidth(sized, 1, 200), sized, `${name}: set width idempotent`)
    assert.equal(tableRowCount(tableAddRow(sized)), 3, `${name}: addRow after sizing`)
    assert.deepEqual(tableColWidths(tableInsertColAt(sized, 0)), [150, 0, 200], `${name}: insertCol shifts colgroup+comment`)
    assert.ok(tableInsertColAt(sized, 0).includes('<colgroup><col style="width:150px"><col><col style="width:200px"></colgroup>'), `${name}: colgroup shifts with new col`)
    assert.equal(tableAlign(src, 'center'), src, `${name}: align no-op`)
    assert.equal(tableMerge(src, 0, 0, 1, 0), src, `${name}: merge no-op on HTML`)
  }
}
{
  // 列表项文本后缩进表 / 列表内多张 Markdown 表 / 目标表解析 tableTargetAt
  const item = '- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  <!-- mo-cols: 150,80 -->'
  assert.equal(isTable(item), true)
  assert.equal(tableRowCount(item), 2)
  assert.equal(tableCellStart(item, 0, 0), item.indexOf('| a |') + 2)
  assert.equal(tableAddRow(item), '- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  |  |  |\n  <!-- mo-cols: 150,80 -->')
  assert.equal(tableDeleteRowAt(item, 1), '- item\n\n  | a | b |\n  | --- | --- |\n  <!-- mo-cols: 150,80 -->')
  assert.equal(tableSetColWidth(item, 0, 180), '- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  <!-- mo-cols: 180,80 -->')
  assert.equal(tableAlign(item, 'center'), '- item\n\n  | a | b |\n  | :---: | :---: |\n  | 1 | 2 |\n  <!-- mo-cols: 150,80 -->')
  const itemMerged = tableMerge(item, 1, 0, 1, 0)
  assert.ok(itemMerged.startsWith('- item\n\n  <table>\n'), itemMerged)
  assert.ok(itemMerged.endsWith('  <!-- mo-cols: 150,80 -->'), itemMerged)
  assert.equal(isHtmlTable(itemMerged), true)
  assert.equal(tableRowCount(tableAddRow(itemMerged)), 3)

  const two = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c | d |\n  | --- | --- |\n  | 3 | 4 |'
  assert.equal(tableRowCount(two, 0), 2, 'first table rows')
  assert.equal(tableRowCount(two, 1), 2, 'second table rows')
  assert.equal(tableTargetAt(two, two.indexOf('| 1 |')), 0)
  assert.equal(tableTargetAt(two, two.indexOf('| 3 |')), 1)
  const twoAdd0 = tableAddRow(two, 0)
  assert.equal(twoAdd0, '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  |  |  |\n- | c | d |\n  | --- | --- |\n  | 3 | 4 |')
  const twoAdd1 = tableAddRow(two, 1)
  assert.equal(twoAdd1, `${two}\n  |  |  |`)
  const twoIns = tableInsertColAt(two, 0, 1)
  assert.equal(twoIns, '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c |  | d |\n  | --- | --- | --- |\n  | 3 |  | 4 |')
  assert.equal(tableDeleteRowAt(two, 1, 1), '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c | d |\n  | --- | --- |')

  // 4 空格缩进仍是代码块不是表；表头/分隔行格数不一致不是表；无外竖线 `- | -` 是列表不是表。
  const badCount = '| a | b | c |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(isTable(badCount), false)
  assert.equal(tableRowCount(badCount), 0)
  assert.equal(tableAddRow(badCount), badCount)
  assert.equal(tableInsertColAt(badCount, 1), badCount)
  assert.equal(tableMerge(badCount, 0, 0, 1, 1), badCount)
  assert.equal(tableDeleteRowAt(badCount, 1), badCount)
  assert.equal(tableSetColWidth(badCount, 0, 100), badCount)
  assert.equal(isTable('| a | b |\n| - | - |\n| 1 | 2 |'), true)
  assert.equal(isTable('a | b\n-- | --\n1 | 2'), true)
  assert.equal(isTable('  | a | b |\n  | --- | --- |\n  | 1 | 2 |'), true)
  assert.equal(isTable('    | a | b |\n    | --- | --- |\n    | 1 | 2 |'), false)
  assert.equal(isTable('a | b\n- | -\n1 | 2'), false)
}
{
  // F-09：插列边界落在 colspan 内部 → 统一挪到跨列格之后的最大列尾；表头/表体新格同一视觉列。
  const b1 = '<table>\n<thead><tr><th colspan="2">AB</th><th>C</th></tr></thead>\n<tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody>\n</table>'
  assert.equal(tableInsertColTarget(b1, 0), 2, 'boundary 1 moves past colspan=2 cell')
  assert.equal(tableInsertColTarget(b1, 1), 2)
  assert.equal(tableInsertColTarget(b1, 2), 3)
  const ins = tableInsertColAt(b1, 0)
  assert.ok(ins.includes('<thead><tr><th colspan="2">AB</th><th></th><th>C</th></tr></thead>'), ins)
  assert.ok(ins.includes('<tbody><tr><td>1</td><td>2</td><td></td><td>3</td></tr></tbody>'), ins)
  assert.equal((ins.match(/<th\b/g) ?? []).length, 3, 'AB + new th + C')
  assert.equal((ins.match(/<td\b/g) ?? []).length, 4, '1,2,new,3')
  // 原数据仍按视觉列对齐：1→0、2→1、C→3、3→3；新格在视觉列 2（header 与 body 同列）。
  assert.equal(tableCellStart(ins, 1, 0), ins.indexOf('>1<') + 1)
  assert.equal(tableCellStart(ins, 1, 1), ins.indexOf('>2<') + 1)
  assert.equal(tableCellStart(ins, 0, 3), ins.indexOf('>C<') + 1)
  assert.equal(tableCellStart(ins, 1, 3), ins.indexOf('>3<') + 1)
  const newTh = tableCellStart(ins, 0, 2)
  const newTd = tableCellStart(ins, 1, 2)
  assert.ok(newTh != null && newTd != null, 'new th/td caret positions exist')
  assert.equal(tableCellStart(ins, 0, 1), tableCellStart(ins, 0, 0), 'colspan cell still covers both visual cols')
  // typing 落在新格，不写进旧 C/2/3
  assert.ok(typeAt(ins, newTh, 'H').includes('<thead><tr><th colspan="2">AB</th><th>H</th><th>C</th></tr></thead>'))
  assert.ok(typeAt(ins, newTd, 'D').includes('<tbody><tr><td>1</td><td>2</td><td>D</td><td>3</td></tr></tbody>'))
  // Tab 导航：2 → 新格 → 3；Shift+Tab 反向
  assert.equal(tableNav(ins, ins.indexOf('>2<') + 1, 1), newTd)
  assert.equal(tableNav(ins, newTd, 1), ins.indexOf('>3<') + 1)
  assert.equal(tableNav(ins, newTd, -1), ins.indexOf('>2<') + 1)
  // colgroup / mo-cols 与 boundary=2 一致：旧 180 仍在 col1，新空列在 col2，旧 C 的 0 到 col3。
  const hm = '<table>\n<colgroup><col><col style="width:180px"><col></colgroup>\n<thead><tr><th colspan="2">AB</th><th>C</th></tr></thead>\n<tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody>\n</table>\n<!-- mo-cols: 0,180,0 -->'
  assert.equal(tableInsertColTarget(hm, 0), 2)
  const hi = tableInsertColAt(hm, 0)
  assert.ok(hi.includes('<colgroup><col><col style="width:180px"><col><col></colgroup>'), hi.slice(0, 180))
  assert.deepEqual(tableColWidths(hi), [0, 180, 0, 0])
  assert.ok(hi.includes('<thead><tr><th colspan="2">AB</th><th></th><th>C</th></tr></thead>'))
  assert.ok(hi.includes('<tbody><tr><td>1</td><td>2</td><td></td><td>3</td></tr></tbody>'))
  // 多步调整：row0 跨 0–1，row1 跨 1–3；点 col0：1→2→4（取所有跨列格的最大列尾），新列在视觉列 4。
  const chain = '<table>\n<thead><tr><th colspan="2">A</th><th colspan="2">B</th></tr></thead>\n<tbody><tr><td>x</td><td colspan="3">y</td></tr></tbody>\n</table>'
  assert.equal(tableInsertColTarget(chain, 0), 4)
  const chained = tableInsertColAt(chain, 0)
  assert.ok(chained.includes('<thead><tr><th colspan="2">A</th><th colspan="2">B</th><th></th></tr></thead>'), chained)
  assert.ok(chained.includes('<tbody><tr><td>x</td><td colspan="3">y</td><td></td></tr></tbody>'), chained)
  // rowspan 合并表插列：新列统一在视觉列 1，rowspan 覆盖行仍对齐；caret 落新格。
  const m3 = tableMerge('| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |', 0, 0, 1, 0)
  assert.equal(tableInsertColTarget(m3, 0), 1)
  const m3Ins = tableInsertColAt(m3, 0)
  assert.ok(m3Ins.includes('<th rowspan="2">a<br>1</th><th></th><th>b</th><th>c</th>'), m3Ins)
  assert.ok(m3Ins.includes('<tr><td></td><td>2</td><td>3</td></tr>'), m3Ins)
  assert.ok(m3Ins.includes('<tr><td>4</td><td></td><td>5</td><td>6</td></tr>'), m3Ins)
  const m3NewTh = tableCellStart(m3Ins, 0, 1)
  const m3NewTd = tableCellStart(m3Ins, 1, 1)
  assert.ok(m3NewTh != null && m3NewTd != null)
  assert.ok(typeAt(m3Ins, m3NewTh, 'H').includes('<th rowspan="2">a<br>1</th><th>H</th><th>b</th><th>c</th>'))
  assert.ok(typeAt(m3Ins, m3NewTd, 'D').includes('<tr><td>D</td><td>2</td><td>3</td></tr>'))
}
{
  // F-10：合并内联保真（与 /tmp/audit2-tables/inline_rust.json + comrak 实测对齐）
  const mergeCell = (cell: string): string => {
    const html = tableMerge(`| ${cell} | Z |\n| --- | --- |\n| q | r |`, 0, 0, 0, 0)
    const m = /<th(?:\s[^>]*)?>([\s\S]*?)<\/th>/.exec(html)
    assert.ok(m, `merged cell not found for ${cell}`)
    return m![1]!
  }
  // 图片 alt：还原 \|、去掉强调/删除线/代码/链接标记；原始 HTML 标签按字面转义；实体保留。
  assert.equal(mergeCell('![a\\|b](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a|b">')
  assert.equal(mergeCell('![*a*](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a">')
  assert.equal(mergeCell('![**a** b](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a b">')
  assert.equal(mergeCell('![`a` b](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a b">')
  assert.equal(mergeCell('![a *b* c](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a b c">')
  assert.equal(mergeCell('![a [b](https://x) c](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a b c">')
  assert.equal(mergeCell('![a <b>x</b> c](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a &lt;b&gt;x&lt;/b&gt; c">')
  assert.equal(mergeCell('![a &amp; b](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a &amp; b">')
  assert.equal(mergeCell('![a ~b~ c](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a b c">')
  assert.equal(mergeCell('![a\\_b](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a_b">')
  assert.equal(mergeCell('![a\\|b *c*](https://e.com/i.png)'), '<img src="https://e.com/i.png" alt="a|b c">')
  const quoteAlt = mergeCell('![a "b" &lt;c&gt;](https://e.com/i.png)')
  assert.ok(quoteAlt.includes('alt="a &quot;b&quot; &lt;c&gt;"'), quoteAlt)
  assert.equal(/alt="[^"]*"[^>]*\sonerror=/.test(quoteAlt), false)
  // 双链别名：\| 还原为 |，目标不再带反斜杠
  assert.equal(mergeCell('[[Note\\|alias]]'), '[[Note|alias]]')
  assert.equal(mergeCell('[[Note]]'), '[[Note]]')
  // 单波浪线 ~del~ 与 ~~ 都渲染 del；3+ 个按 comrak 字面
  assert.equal(mergeCell('~del~ a~b~c'), '<del>del</del> a<del>b</del>c')
  assert.equal(mergeCell('~~del~~'), '<del>del</del>')
  assert.equal(mergeCell('~~~del~~~'), '~~~del~~~')
  assert.equal(mergeCell('~a~~b~'), '<del>a~~b</del>')
  assert.equal(mergeCell('~~a~b~~'), '<del>a~b</del>')
  assert.equal(mergeCell('x ~a b~ y'), 'x <del>a b</del> y')
  assert.equal(mergeCell('x ~ a ~ y'), 'x ~ a ~ y')
  assert.equal(mergeCell('~a~b~c~d~'), '<del>a</del>b<del>c</del>d~')
  assert.equal(mergeCell('a~b~c'), 'a<del>b</del>c')
  // link title 保留（单/双/括号引号、转义引号）；raw <a name> 开闭成对；危险 href 无悬空 </a>
  assert.equal(mergeCell('[a](https://e.com "title")'), '<a href="https://e.com" title="title">a</a>')
  assert.equal(mergeCell("[a](https://e.com 'title')"), '<a href="https://e.com" title="title">a</a>')
  assert.equal(mergeCell('[a](https://e.com (title))'), '<a href="https://e.com" title="title">a</a>')
  assert.equal(mergeCell('[a](https://e.com "ti\\"tle")'), '<a href="https://e.com" title="ti&quot;tle">a</a>')
  assert.equal(mergeCell('<a name="x">y</a>'), '<a name="x">y</a>')
  assert.equal(mergeCell('<a name="x">y</a> z <a name="q">w</a>'), '<a name="x">y</a> z <a name="q">w</a>')
  assert.equal(mergeCell('<a href="javascript:alert(1)">x</a>'), 'x')
  assert.equal(mergeCell('<a href="https://ok" onclick="x">y</a>'), '<a href="https://ok">y</a>')
  // 安全面不削弱：危险 scheme/脚本/事件属性仍被拒或转义；title 内引号不能注入属性。
  const um = tableMerge(
    '| [x](javascript:alert(1)) | <script>alert(1)</script> |\n| --- | --- |\n| ![i](data:text/html;base64,xx) | <img src="cat.png" onerror="x()"> |',
    1,
    0,
    1,
    0,
  )
  assert.equal(um.includes('<script'), false)
  assert.equal(um.includes('onerror'), false)
  assert.equal(/href="javascript:/i.test(um), false)
  assert.equal(um.includes('data:text/html'), false)
  const inj = mergeCell('[a](https://e.com "x\\" onmouseover=\\"alert(1)")')
  assert.ok(inj.includes('title="x&quot; onmouseover=&quot;alert(1)"'), inj)
  assert.equal(inj.includes('" onmouseover="'), false, 'title quotes escaped; no injected attribute')
}
{
  // F-11：mo-cols 只认表尾整行注释（可空行/多行）；只删表尾；addRow 插在表格紧后、空行/注释之前。
  const cellComment = '| a | b |\n| --- | --- |\n| <!-- mo-cols: 111,222 --> | 2 |'
  assert.equal(isTable(cellComment), true)
  assert.deepEqual(tableColWidths(cellComment), [], 'cell comment is not column widths')
  const sizedCell = tableSetColWidth(cellComment, 0, 150)
  assert.ok(sizedCell.includes('| <!-- mo-cols: 111,222 --> | 2 |'), sizedCell)
  assert.ok(!sizedCell.includes('|  | 2 |'), 'cell content must not be deleted')
  assert.deepEqual(tableColWidths(sizedCell), [150, 0])
  assert.equal((sizedCell.match(/<!--\s*mo-cols:/g) ?? []).length, 2, 'cell literal + tail comment')
  // 表前注释不是列宽，也不能被当成表头
  const before = '<!-- mo-cols: 300,0 -->\n| a | b |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(isTable(before), false, 'leading comment is not a table header')
  assert.deepEqual(tableColWidths(before), [])
  // 表 + 空行 + 注释：表尾注释；addRow 新行紧贴表体（空行/注释之前）
  const blank = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n<!-- mo-cols: 100,0 -->'
  assert.equal(isTable(blank), true)
  assert.deepEqual(tableColWidths(blank), [100, 0])
  const added = tableAddRow(blank)
  assert.equal(added, '| a | b |\n| --- | --- |\n| 1 | 2 |\n|  |  |\n\n<!-- mo-cols: 100,0 -->')
  assert.equal(isTable(added), true)
  assert.equal(tableRowCount(added), 3)
  assert.deepEqual(tableColWidths(added), [100, 0])
  const resized = tableSetColWidth(blank, 1, 220)
  assert.deepEqual(tableColWidths(resized), [100, 220])
  assert.equal((resized.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  assert.ok(resized.endsWith('\n<!-- mo-cols: 100,220 -->'), resized)
  // 多行注释（Rust is_mo_cols_comment/merge_table_width_comments 也认）：只读表尾；set/add 保持注释位置。
  const multi = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n<!--\nmo-cols: 100,0\n-->'
  assert.equal(isTable(multi), true)
  assert.deepEqual(tableColWidths(multi), [100, 0])
  const multiSet = tableSetColWidth(multi, 1, 240)
  assert.deepEqual(tableColWidths(multiSet), [100, 240])
  assert.ok(multiSet.endsWith('\n<!-- mo-cols: 100,240 -->'))
  assert.ok(tableAddRow(multi).includes('| 1 | 2 |\n|  |  |\n\n<!--\nmo-cols: 100,0\n-->'), tableAddRow(multi))
  // 注释之后还有正文：不是表尾注释
  const followed = '| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- mo-cols: 100,0 -->\n\ntail'
  assert.deepEqual(tableColWidths(followed), [])
  // 重复表尾注释：读最后一条；设置后收成一条（旧行为）
  const dup = '| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- mo-cols: 100,0 -->\n<!-- mo-cols: 120,0 -->'
  assert.deepEqual(tableColWidths(dup), [120, 0])
  const dupSet = tableSetColWidth(dup, 0, 180)
  assert.equal((dupSet.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  assert.deepEqual(tableColWidths(dupSet), [180, 0])
  // HTML 表：单元格/表内注释不是列宽且不被删；表尾多行注释可读/可改；addRow 保留注释位置。
  const htmlCell = '<table>\n<thead><tr><th>A</th><th>B</th></tr></thead>\n<tbody><tr><td><!-- mo-cols: 111,222 --></td><td>2</td></tr></tbody>\n</table>'
  assert.deepEqual(tableColWidths(htmlCell), [])
  const htmlSet = tableSetColWidth(htmlCell, 0, 150)
  assert.ok(htmlSet.includes('<td><!-- mo-cols: 111,222 --></td>'), htmlSet)
  assert.deepEqual(tableColWidths(htmlSet), [150, 0])
  const htmlBlank = '<table>\n<thead><tr><th>A</th><th>B</th></tr></thead>\n<tbody><tr><td>1</td><td>2</td></tr></tbody>\n</table>\n\n<!--\nmo-cols: 100,0\n-->'
  assert.deepEqual(tableColWidths(htmlBlank), [100, 0])
  const htmlAdded = tableAddRow(htmlBlank)
  assert.equal((htmlAdded.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  assert.ok(htmlAdded.includes('</table>\n\n<!--\nmo-cols: 100,0\n-->'), htmlAdded)
  assert.ok(htmlAdded.includes('<tr><td></td><td></td></tr>\n</tbody>'), htmlAdded)
  const htmlIns = tableInsertColAt(htmlBlank, 0)
  assert.deepEqual(tableColWidths(htmlIns), [100, 0, 0], 'new col after col0 gets 0; old widths stay')
  assert.equal((htmlIns.match(/<!--\s*mo-cols:/g) ?? []).length, 1)
  assert.ok(htmlIns.endsWith('</table>\n\n<!-- mo-cols: 100,0,0 -->'), 'insert column preserves the blank line before the only width comment')
}
{
  // F-12：多顶层/任意嵌套 HTML 表：按目标表解析与改写；外层操作不碰内层，内层操作不碰外层。
  const nested =
    '<table>\n<thead><tr><th>A</th><th>B</th></tr></thead>\n<tbody>\n' +
    '<tr><td><table><tr><td>inner</td></tr></table></td><td>x</td></tr>\n' +
    '<tr><td>y</td><td>z</td></tr>\n</tbody>\n</table>'
  assert.equal(isHtmlTable(nested), true, 'nested raw HTML table is supported')
  assert.equal(isTable(nested), false)
  const infos = htmlTableInfos(nested)
  assert.equal(infos.length, 2, 'outer + inner tables')
  assert.deepEqual(infos.map((t) => [t.index, t.parent]), [[0, -1], [1, 0]], 'parent links')
  assert.equal(infos[0]!.rows.length, 3, 'outer direct rows only')
  assert.equal(infos[1]!.rows.length, 1, 'inner direct rows')
  assert.deepEqual(infos[0]!.rows[1]!.cells.map((c) => c.tag), ['td', 'td'], 'outer row 1 cells')
  const innerPos = nested.indexOf('inner')
  const xPos = nested.indexOf('>x<') + 1
  const yPos = nested.indexOf('>y<') + 1
  const zPos = nested.indexOf('>z<') + 1
  assert.equal(tableIndexAt(nested, innerPos), 1, 'index at inner cell = inner table')
  assert.equal(tableIndexAt(nested, xPos), 0, 'index at outer cell = outer table')
  assert.equal(tableTargetAt(nested, innerPos), 1)
  assert.equal(tableTargetAt(nested, zPos), 0)
  assert.equal(tableRowCount(nested, 0), 3)
  assert.equal(tableRowCount(nested, 1), 1)
  assert.equal(tableCellStart(nested, 1, 1), xPos, 'outer cell x start')
  assert.equal(tableCellStart(nested, 2, 0), yPos)
  assert.equal(tableCellStart(nested, 0, 0, 1), nested.indexOf('>inner<') + 1, 'inner cell start via target table')
  assert.equal(tableCellStartAtIndex(nested, 0, 0, 1), nested.indexOf('>inner<') + 1)
  assert.equal(tableCellStart(nested, 1, 0), nested.indexOf('<table><tr><td>inner'), 'outer cell containing inner starts at inner table markup')
  assert.deepEqual(tableCaretCell(nested, innerPos), { row: 0, cell: 0 }, 'caret in inner cell')
  assert.deepEqual(tableCaretCell(nested, innerPos, 1), { row: 0, cell: 0 })
  assert.deepEqual(tableCaretCell(nested, xPos), { row: 1, cell: 1 }, 'caret in outer cell')
  assert.equal(tableDataIndex(nested, innerPos), 0, 'data index in inner table')
  assert.equal(tableDataIndex(nested, innerPos, 1), 0)
  assert.equal(tableDataIndex(nested, xPos), 3, 'outer data index counts direct cells: A,B,inner,x')
  assert.equal(tableColIndex(nested, innerPos), 0)
  assert.equal(tableColIndex(nested, xPos), 1)
  assert.equal(tableNav(nested, innerPos, 1), 'add', 'inner last cell Tab adds row to inner')
  assert.equal(tableNav(nested, xPos, 1), yPos, 'outer x -> next row y')
  assert.equal(tableNav(nested, zPos, -1), yPos)
  assert.equal(tableNav(nested, innerPos, 1, 1), 'add')

  // 外层加行：只动外层，内层表原样保留
  const outerAdd = tableAddRow(nested, 0)
  assert.ok(outerAdd.includes('<tr><td><table><tr><td>inner</td></tr></table></td><td>x</td></tr>'), 'outer add keeps inner intact')
  assert.ok(outerAdd.includes('<tr><td>y</td><td>z</td></tr>\n<tr><td></td><td></td></tr>\n</tbody>'), outerAdd)
  assert.equal(tableRowCount(outerAdd, 0), 4)
  assert.equal(tableRowCount(outerAdd, 1), 1, 'inner rows unchanged by outer add')
  // 内层加行：只动内层，外层行/格原样保留
  const innerAdd = tableAddRow(nested, 1)
  assert.ok(innerAdd.includes('<tr><td><table><tr><td>inner</td></tr>\n<tr><td></td></tr>\n</table></td><td>x</td></tr>'), innerAdd)
  assert.equal(tableRowCount(innerAdd, 0), 3, 'outer rows unchanged by inner add')
  assert.equal(tableRowCount(innerAdd, 1), 2, 'inner rows +1')
  // 内层加行后的光标：落到内层新行第一格（可输入）
  const innerNewCell = tableCellStart(innerAdd, tableRowCount(innerAdd, 1) - 1, 0, 1)
  assert.ok(innerNewCell != null)
  assert.ok(typeAt(innerAdd, innerNewCell, 'I').includes('<tr><td>inner</td></tr>\n<tr><td>I</td></tr>\n</table></td><td>x</td>'), 'typing in inner new row stays inner')
  const outerNewCell = tableCellStart(outerAdd, 3, 0, 0)
  assert.ok(outerNewCell != null)
  assert.ok(typeAt(outerAdd, outerNewCell, 'O').includes('<tr><td>O</td><td></td></tr>\n</tbody>'), 'typing in outer new row stays outer')

  // 外层插列：外层每行加格；内层表不增列
  const outerIns = tableInsertColAt(nested, 0, 0)
  assert.ok(outerIns.includes('<thead><tr><th>A</th><th></th><th>B</th></tr></thead>'), outerIns)
  assert.ok(outerIns.includes('<tr><td><table><tr><td>inner</td></tr></table></td><td></td><td>x</td></tr>'), 'outer insert col keeps inner table')
  assert.ok(outerIns.includes('<tr><td>y</td><td></td><td>z</td></tr>'), outerIns)
  assert.equal(tableRowCount(outerIns, 1), 1)
  assert.equal(tableColIndex(outerIns, outerIns.indexOf('>inner<') + 1), 0, 'inner col unchanged by outer insert')
  // 内层插列：只动内层
  const innerIns = tableInsertColAt(nested, 0, 1)
  assert.ok(innerIns.includes('<table><tr><td>inner</td><td></td></tr></table>'), innerIns)
  assert.ok(innerIns.includes('<tr><td>y</td><td>z</td></tr>'), 'outer rows unchanged by inner insert')
  assert.equal(tableColIndex(innerIns, innerIns.indexOf('>inner<') + 1), 0)
  assert.equal(tableColIndex(innerIns, innerIns.indexOf('>x<') + 1), 1, 'outer col index unchanged')
  // caret-based tableInsertCol 也按光标所在表
  assert.ok(tableInsertCol(nested, innerPos).includes('<table><tr><td>inner</td><td></td></tr></table>'))
  assert.ok(tableInsertCol(nested, nested.indexOf('>A<') + 1).includes('<thead><tr><th>A</th><th></th><th>B</th></tr></thead>'), 'caret in outer col 0 inserts after col 0')
  assert.ok(tableInsertCol(nested, xPos).includes('<thead><tr><th>A</th><th>B</th><th></th></tr></thead>'), 'caret in outer col 1 inserts after col 1')
  assert.ok(tableInsertCol(nested, xPos).includes('<tr><td><table><tr><td>inner</td></tr></table></td><td>x</td><td></td></tr>'), 'outer caret insert col keeps inner table intact')
  assert.equal(tableInsertColTarget(nested, 0, 0), 1)
  assert.equal(tableInsertColTarget(nested, 0, 1), 1)

  // 内层列宽：只写内层 colgroup；外层不受影响
  const innerW = tableSetColWidth(nested, 0, 120, 1)
  assert.ok(innerW.includes('<table><colgroup><col style="width:120px"></colgroup><tr><td>inner</td></tr></table>'), innerW)
  assert.equal(innerW.split('<colgroup>').length - 1, 1, 'only inner table gets a colgroup')
  assert.deepEqual(tableColWidths(innerW, 1), [120])
  assert.deepEqual(tableColWidths(innerW, 0), [], 'outer unaffected by inner width')
  // 外层列宽：只写外层 colgroup，内层保持原样
  const outerW = tableSetColWidth(nested, 1, 180, 0)
  assert.ok(outerW.includes('<table><colgroup><col><col style="width:180px"></colgroup>'), outerW)
  assert.ok(outerW.includes('<tr><td><table><tr><td>inner</td></tr></table></td><td>x</td></tr>'), 'outer width keeps inner intact')
  assert.deepEqual(tableColWidths(outerW, 0), [0, 180])
  assert.deepEqual(tableColWidths(outerW, 1), [])
  // 外层再插列：宽度/表头/表体一致；内层不受影响
  const outerWIns = tableInsertColAt(outerW, 0, 0)
  assert.deepEqual(tableColWidths(outerWIns, 0), [0, 0, 180], 'outer widths shift')
  assert.ok(outerWIns.includes('<colgroup><col><col><col style="width:180px"></colgroup>'), outerWIns)
  assert.ok(outerWIns.includes('<tr><td><table><tr><td>inner</td></tr></table></td><td></td><td>x</td></tr>'), 'inner intact after outer width+insert')

  // 删行：外层删 y/z 行不动内层；内层删自己的行不动外层
  const nested2 = '<table>\n<thead><tr><th>A</th><th>B</th></tr></thead>\n<tbody>\n<tr><td><table>\n<tr><td>i1</td></tr>\n<tr><td>i2</td></tr>\n</table></td><td>x</td></tr>\n<tr><td>y</td><td>z</td></tr>\n</tbody>\n</table>'
  const innerDel = tableDeleteRowAt(nested2, 1, 1)
  assert.ok(innerDel.includes('<table>\n<tr><td>i1</td></tr>\n</table>'), innerDel)
  assert.equal(tableRowCount(innerDel, 1), 1)
  assert.equal(tableRowCount(innerDel, 0), 3, 'outer rows unchanged by inner delete')
  assert.ok(innerDel.includes('<tr><td>y</td><td>z</td></tr>'), 'outer data row intact')
  const innerDelByCaret = tableDeleteRow(nested2, nested2.indexOf('>i2<') + 1)
  assert.equal(innerDelByCaret, innerDel, 'caret-based delete on inner row targets inner table')
  const outerDel = tableDeleteRowAt(nested2, 2, 0)
  assert.equal(tableRowCount(outerDel, 0), 2)
  assert.equal(tableRowCount(outerDel, 1), 2, 'inner rows unchanged by outer delete')
  assert.ok(outerDel.includes('<tr><td><table>\n<tr><td>i1</td></tr>\n<tr><td>i2</td></tr>\n</table></td><td>x</td></tr>'), 'inner table intact after outer row delete')
  assert.equal(tableDeleteRowAt(nested2, 0, 1), nested2, 'inner header protected')
  assert.equal(tableDeleteRowAt(nested2, 0, 0), nested2, 'outer header protected')
  assert.equal(tableAlign(nested2, 'center'), nested2, 'align no-op')
  assert.equal(tableMerge(nested2, 0, 0, 1, 1), nested2, 'merge no-op on nested HTML')

  // 多顶层 <table>：同一 HTML 块（相邻/同块）按各自目标表操作；宽度写各自 colgroup。
  const multi = '<table><tr><td>a1</td><td>a2</td></tr></table>\n<table><tr><td>b1</td><td>b2</td></tr></table>'
  assert.equal(isHtmlTable(multi), true)
  assert.equal(htmlTableInfos(multi).length, 2)
  assert.equal(tableRowCount(multi, 0), 1)
  assert.equal(tableRowCount(multi, 1), 1)
  assert.equal(tableIndexAt(multi, multi.indexOf('a1')), 0)
  assert.equal(tableIndexAt(multi, multi.indexOf('b1')), 1)
  assert.equal(tableCellStart(multi, 0, 0, 1), multi.indexOf('b1'))
  assert.equal(tableCellStartAtIndex(multi, 0, 1, 1), multi.indexOf('b2'))
  assert.deepEqual(tableCaretCell(multi, multi.indexOf('b2')), { row: 0, cell: 1 })
  assert.equal(tableNav(multi, multi.indexOf('a2'), 1), 'add', 'table 0 last cell adds row in table 0')
  const m0Add = tableAddRow(multi, 0)
  assert.equal(m0Add, '<table><tr><td>a1</td><td>a2</td></tr>\n<tr><td></td><td></td></tr>\n</table>\n<table><tr><td>b1</td><td>b2</td></tr></table>')
  assert.equal(tableRowCount(m0Add, 0), 2)
  assert.equal(tableRowCount(m0Add, 1), 1, 'second table untouched by first add')
  const m1Add = tableAddRow(multi, 1)
  assert.equal(m1Add, '<table><tr><td>a1</td><td>a2</td></tr></table>\n<table><tr><td>b1</td><td>b2</td></tr>\n<tr><td></td><td></td></tr>\n</table>')
  assert.equal(tableRowCount(m1Add, 0), 1, 'first table untouched by second add')
  assert.equal(tableRowCount(m1Add, 1), 2)
  assert.equal(tableInsertColAt(multi, 0, 0), '<table><tr><td>a1</td><td></td><td>a2</td></tr></table>\n<table><tr><td>b1</td><td>b2</td></tr></table>')
  assert.equal(tableInsertColAt(multi, 0, 1), '<table><tr><td>a1</td><td>a2</td></tr></table>\n<table><tr><td>b1</td><td></td><td>b2</td></tr></table>')
  const m1W = tableSetColWidth(multi, 1, 120, 1)
  assert.equal(m1W, '<table><tr><td>a1</td><td>a2</td></tr></table>\n<table><colgroup><col><col style="width:120px"></colgroup><tr><td>b1</td><td>b2</td></tr></table>')
  assert.deepEqual(tableColWidths(m1W, 0), [])
  assert.deepEqual(tableColWidths(m1W, 1), [0, 120])
  // 多表下 tableSetColWidth 不写有歧义的全局 mo-cols（只更新目标表 colgroup）
  assert.equal((m1W.match(/<!--\s*mo-cols:/g) ?? []).length, 0, 'multi-table widths live in each colgroup')
  assert.equal(tableDeleteRowAt(multi, 1, 1), multi, 'multi table with 1 row protects header')
  const multi2 = '<table><tr><td>a1</td></tr><tr><td>a2</td></tr></table>\n<table><tr><td>b1</td></tr><tr><td>b2</td></tr></table>'
  assert.equal(tableDeleteRowAt(multi2, 1, 1), '<table><tr><td>a1</td></tr><tr><td>a2</td></tr></table>\n<table><tr><td>b1</td></tr></table>')
  assert.equal(tableDeleteRowAt(multi2, 1, 0), '<table><tr><td>a1</td></tr></table>\n<table><tr><td>b1</td></tr><tr><td>b2</td></tr></table>')
  assert.equal(tableNav(multi2, multi2.indexOf('a2'), 1), 'add')
  assert.equal(tableNav(multi2, multi2.indexOf('b1'), 1), multi2.indexOf('b2'), 'second table first cell Tab -> second cell')
  assert.equal(tableNav(multi2, multi2.indexOf('b2'), 1), 'add', 'last cell of second table adds')
  // 相邻两表在一个 HTML 块：容器内也可
  const qNested = '> <table>\n> <tr><td><table><tr><td>in</td></tr></table></td><td>x</td></tr>\n> </table>'
  assert.equal(isHtmlTable(qNested), true)
  assert.equal(htmlTableInfos(qNested).length, 2)
  assert.equal(htmlTableInfos(qNested).every((t) => t.container), true)
  const qOuterAdd = tableAddRow(qNested, 0)
  assert.ok(qOuterAdd.includes('> <tr><td><table><tr><td>in</td></tr></table></td><td>x</td></tr>'), 'container outer add keeps inner')
  assert.ok(qOuterAdd.includes('> <tr><td></td><td></td></tr>'), 'container outer new row inline')
  assert.equal(tableRowCount(qOuterAdd, 0), 2)
  assert.equal(tableRowCount(qOuterAdd, 1), 1)
  const qInnerAdd = tableAddRow(qNested, 1)
  assert.ok(qInnerAdd.includes('<table><tr><td>in</td></tr><tr><td></td></tr></table>'), qInnerAdd)
  assert.ok(qInnerAdd.startsWith('> <table>\n> <tr><td><table>'), 'container prefixes preserved for nested inner add')
  assert.equal(tableRowCount(qInnerAdd, 0), 1)
  assert.equal(tableRowCount(qInnerAdd, 1), 2)
  const qInnerW = tableSetColWidth(qNested, 0, 100, 1)
  assert.ok(qInnerW.includes('<table><colgroup><col style="width:100px"></colgroup><tr><td>in</td></tr></table>'), qInnerW)
  assert.equal(qInnerW.includes('> <!-- mo-cols'), false, 'nested inner width does not append a global comment')
  assert.deepEqual(tableColWidths(qInnerW, 1), [100])
  assert.deepEqual(tableColWidths(qInnerW, 0), [])
  // 容器内嵌套：外层列宽只写外层 colgroup（多表不写全局注释），内层布局不动
  const qOuterW = tableSetColWidth(qNested, 0, 160, 0)
  assert.ok(qOuterW.startsWith('> <table><colgroup><col style="width:160px"><col></colgroup>'), qOuterW)
  assert.ok(qOuterW.includes('<tr><td><table><tr><td>in</td></tr></table></td><td>x</td></tr>'), qOuterW)
  assert.equal(qOuterW.split('<colgroup>').length - 1, 1, 'only outer colgroup added in container nested')
  assert.deepEqual(tableColWidths(qOuterW, 0), [160, 0])
  assert.deepEqual(tableColWidths(qOuterW, 1), [])
  assert.equal(qOuterW.includes('<!-- mo-cols'), false, 'container nested outer width uses colgroup only')
  // 容器内嵌套：外层插列/内层插列互不影响，前缀保留
  const qOuterIns = tableInsertColAt(qNested, 0, 0)
  assert.ok(qOuterIns.startsWith('> <table>\n> <tr><td><table><tr><td>in</td></tr></table></td><td></td><td>x</td></tr>'), qOuterIns)
  const qInnerIns = tableInsertColAt(qNested, 0, 1)
  assert.ok(qInnerIns.includes('> <tr><td><table><tr><td>in</td><td></td></tr></table></td><td>x</td></tr>'), qInnerIns)
  assert.equal(tableInsertColTarget(qNested, 0, 0), 1)
  assert.equal(tableInsertColTarget(qNested, 0, 1), 1)
}

// ---- 第四轮：容器/多表/嵌套补充（CRLF、多区域 API、空单元格 caret 定位） ----
{
  // 容器 CRLF：加行/插列/删行/列宽/合并都保持 CRLF，容器前缀完整
  const qcrlf = '> | a | b |\r\n> | --- | --- |\r\n> | 1 | 2 |\r\n> | 3 | 4 |'
  assert.equal(/\r?\n/.test(qcrlf), true)
  assert.equal(tableAddRow(qcrlf), '> | a | b |\r\n> | --- | --- |\r\n> | 1 | 2 |\r\n> | 3 | 4 |\r\n> |  |  |')
  assert.equal(
    tableInsertColAt(qcrlf, 0),
    '> | a |  | b |\r\n> | --- | --- | --- |\r\n> | 1 |  | 2 |\r\n> | 3 |  | 4 |',
  )
  assert.equal(tableDeleteRowAt(qcrlf, 2), '> | a | b |\r\n> | --- | --- |\r\n> | 1 | 2 |')
  assert.equal(tableAlign(qcrlf, 'center'), '> | a | b |\r\n> | :---: | :---: |\r\n> | 1 | 2 |\r\n> | 3 | 4 |')
  const qSizedCrlf = tableSetColWidth(qcrlf, 1, 200)
  assert.equal(qSizedCrlf, `${qcrlf}\r\n> <!-- mo-cols: 0,200 -->`)
  assert.deepEqual(tableColWidths(qSizedCrlf), [0, 200])
  assert.equal(tableAddRow(qSizedCrlf), '> | a | b |\r\n> | --- | --- |\r\n> | 1 | 2 |\r\n> | 3 | 4 |\r\n> |  |  |\r\n> <!-- mo-cols: 0,200 -->')
  const qMergedCrlf = tableMerge(qcrlf, 1, 0, 1, 0)
  assert.equal(/(?<!\r)\n/.test(qMergedCrlf), false, 'container merge keeps CRLF')
  assert.ok(qMergedCrlf.startsWith('> <table>\r\n'), qMergedCrlf.slice(0, 40))
  assert.equal(tableRowCount(qMergedCrlf), 3)
  assert.ok(tableAddRow(qMergedCrlf).includes('> <tr><td></td><td></td></tr></tbody>'))
  // 列表 CRLF + 注释：行首缩进/注释都保持 CRLF
  const lcrlf = '- | a | b |\r\n  | --- | --- |\r\n  | 1 | 2 |'
  assert.equal(tableAddRow(lcrlf), '- | a | b |\r\n  | --- | --- |\r\n  | 1 | 2 |\r\n  |  |  |')
  assert.equal(tableSetColWidth(lcrlf, 0, 150), `${lcrlf}\r\n  <!-- mo-cols: 150,0 -->`)
  const lMergedCrlf = tableMerge(lcrlf, 1, 0, 1, 0)
  assert.equal(/(?<!\r)\n/.test(lMergedCrlf), false, 'list container merge keeps CRLF')
  assert.ok(lMergedCrlf.startsWith('- <table>\r\n  <thead>'), lMergedCrlf.slice(0, 40))
}
{
  // 同块多张 Markdown 容器表：tableInsertCol(caret) 按光标所在区域；tableEmptyCellAt 指向加行后的空格
  const two = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c | d |\n  | --- | --- |\n  | 3 | 4 |'
  assert.equal(tableTargetAt(two, two.indexOf('| 1 |')), 0)
  assert.equal(tableTargetAt(two, two.indexOf('| 3 |')), 1)
  assert.equal(
    tableInsertCol(two, two.indexOf('| c |') + 2),
    '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c |  | d |\n  | --- | --- | --- |\n  | 3 |  | 4 |',
  )
  assert.equal(
    tableDeleteRow(two, two.indexOf('| 3 |') + 2),
    '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- | c | d |\n  | --- | --- |',
  )
  const qAdded = tableAddRow('> | a | b |\n> | --- | --- |\n> | 1 | 2 |')
  assert.deepEqual(tableEmptyCellAt(qAdded, tableCellStart(qAdded, 2, 0)!), { table: 0, row: 2, cell: 0 })
  assert.equal(tableEmptyCellAt(qAdded, tableCellStart(qAdded, 1, 0)!), null)
  // 非空格不命中
  assert.equal(tableEmptyCellAt(qAdded, qAdded.indexOf('a')), null)
  // 列表容器加行后的空格
  const lAdded = tableAddRow('- | a | b |\n  | --- | --- |\n  | 1 | 2 |')
  assert.deepEqual(tableEmptyCellAt(lAdded, tableCellStart(lAdded, 2, 1)!), { table: 0, row: 2, cell: 1 })
  // HTML 表（空 raw 格）不归 tableEmptyCellAt 管（由 table-dom 的 HTML 分支处理）
  assert.equal(tableEmptyCellAt('<table><tr><td></td></tr></table>', 12), null)
  // 手写 HTML 省略可选闭合标签（</td>/</tr>）：仍按目标表/行解析，操作只改目标行
  const loose = '<table>\n<tr><td>a<td>b\n<tr><td>1<td>2\n</table>'
  assert.equal(isHtmlTable(loose), true)
  assert.equal(tableRowCount(loose, 0), 2)
  assert.deepEqual(htmlTableInfos(loose)[0]!.rows.map((r) => r.cells.length), [2, 2])
  assert.equal(tableCellStart(loose, 1, 1), loose.indexOf('>2') + 1)
  assert.equal(tableCellStart(loose, 0, 1), loose.indexOf('>b') + 1)
  assert.equal(
    tableAddRow(loose, 0),
    '<table>\n<tr><td>a<td>b\n<tr><td>1<td>2\n<tr><td></td><td></td></tr>\n</table>',
  )
  assert.equal(tableRowCount(tableAddRow(loose, 0), 0), 3)
  assert.equal(
    tableInsertColAt(loose, 0, 0),
    '<table>\n<tr><td>a<td></td><td>b\n<tr><td>1<td></td><td>2\n</table>',
  )
  assert.equal(tableDeleteRowAt(loose, 1, 0), '<table>\n<tr><td>a<td>b\n</table>')
  const looseNested = '<table><tr><td><table><tr><td>x<td>y</table><td>z</table>'
  assert.equal(isHtmlTable(looseNested), true)
  assert.equal(htmlTableInfos(looseNested).length, 2)
  assert.equal(tableRowCount(looseNested, 0), 1)
  assert.equal(tableRowCount(looseNested, 1), 1)
  assert.ok(tableAddRow(looseNested, 1).includes('<table><tr><td>x<td>y\n<tr><td></td><td></td></tr>\n</table><td>z</table>'))
  const looseOuterAdded = tableAddRow(looseNested, 0)
  assert.ok(looseOuterAdded.includes('</table><td>z\n<tr><td></td><td></td></tr>'))
  assert.equal(tableRowCount(looseOuterAdded, 0), 2)
  assert.equal(tableRowCount(looseOuterAdded, 1), 1)
  // tableCellOffset 兼容旧 API：容器内单元格结构起点/末尾 'add'
  const q0 = '> | a | b |\n> | --- | --- |\n> | 1 | 2 |'
  assert.equal(tableCellOffset(q0, q0.indexOf('a'), 1), q0.indexOf(' b |'))
  assert.equal(tableCellOffset(q0, q0.indexOf('b'), -1), q0.indexOf(' a |'))
  assert.equal(tableCellOffset(q0, q0.indexOf('2'), 1), 'add')
  // 无首尾竖线的容器表（引用/列表）同样识别；新行用带竖线空行（comrak 同表，F-04）
  const qbl = '> a | b\n> --- | ---\n> 1 | 2'
  const lbl = '- a | b\n  --- | ---\n  1 | 2'
  assert.equal(isTable(qbl), true)
  assert.equal(isTable(lbl), true)
  assert.equal(tableRowCount(qbl), 2)
  assert.equal(tableCellStart(qbl, 1, 1), qbl.indexOf('2'))
  assert.equal(tableAddRow(qbl), '> a | b\n> --- | ---\n> 1 | 2\n> |  |  |')
  assert.equal(tableAddRow(lbl), '- a | b\n  --- | ---\n  1 | 2\n  |  |  |')
  assert.equal(tableInsertColAt(qbl, 0), '> a |  | b\n> --- | --- | ---\n> 1 |  | 2')
  assert.equal(tableAlign(qbl, 'center'), '> a | b\n> :---: | :---:\n> 1 | 2')
  assert.equal(tableSetColWidth(qbl, 0, 150), '> a | b\n> --- | ---\n> 1 | 2\n> <!-- mo-cols: 150,0 -->')
  assert.ok(tableMerge(qbl, 1, 0, 1, 1).startsWith('> <table>\n> <thead>'))
  assert.ok(tableMerge(qbl, 1, 0, 1, 1).includes('> <tr><td colspan="2">1<br>2</td></tr>'))
}
console.log('table-round4 ok')
