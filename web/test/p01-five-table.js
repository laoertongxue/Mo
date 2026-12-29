import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { tableState, clearCellRange, paintCellRange } from '/src/editor/tables.ts'
import { scroller } from '/src/app/dom.ts'
import { tableColWidths, tableCellStart } from '/src/markup-edit.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const original = await read()
  const { activeBlock, caretRaw } = editorState
  const scroll = scroller.scrollTop
  const head = '| 工序 | 负责人 | 数量 |\n| :--- | :---: | ---: |'
  const first = '| 裁剪 | 小周 | 10 |'
  const second = '| 缝制 | 小何 | 20 |'
  const widths = '<!-- mo-cols: 120,140,100 -->'
  const src = [head, first, second, widths].join('\n')
  const doc = value => '计划\n\n' + value + '\n\n周五复核。'
  const table = () => editorState.v.nodeAt(1).querySelector('table')
  const live = () => document.querySelector('.table-controls')
  const control = action => live()?.querySelector('[data-table-action="' + action + '"]')
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(55)
  }
  const pointer = (el, name, buttons = 0, fraction = .5) => {
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new PointerEvent('pointer' + name, {
      bubbles:true, cancelable:true, pointerType:'mouse', pointerId:41, button:0, buttons,
      clientX:r.left + r.width * fraction, clientY:r.top + r.height * fraction,
    }))
  }
  const hover = async (row, col) => {
    const cell = table().rows[row].cells[col]
    pointer(cell, 'move')
    const bar = await until('.table-controls')
    ck(bar.dataset.row === String(row) && bar.dataset.col === String(col), '行列指示跟随当前单元格')
    return cell
  }
  const option = label => [...live().querySelectorAll('.table-axis-menu button')].find(b => b.textContent === label)
  const escape = () => proxy.ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))
  try {
    await reset(doc(src))
    await activate(1, src.indexOf('小周'))
    const cell = await hover(1, 1)
    for (const name of ['row', 'col', 'add-row', 'add-col']) {
      const b = control(name)
      const r = b.getBoundingClientRect()
      ck(r.width > 0 && r.height > 0 && document.elementFromPoint(r.left + r.width/2, r.top + r.height/2) === b,
        '边缘按钮可实际命中 ' + name)
    }
    const r = cell.getBoundingClientRect()
    ck(cell.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)), '指示层不抢单元格点击')
    pointer(control('add-row'), 'enter')
    ck(!live().querySelector('.table-drop').hidden, '快速插行显示落点')
    control('add-row').click()
    type('新')
    await settle()
    const added = src.replace(second, '|  |  |  |\n' + second)
    const typed = added.replace('|  |  |  |', '|  |  新|  |')
    ck(await read() === doc(typed), '快速插行后不等回包直接打字，落在新行同列', await read())
    await doUndo()
    ck(await read() === doc(added), '撤销首笔输入保留新增行')
    await doUndo()
    await settle()
    ck(await read() === doc(src), '再撤销一笔还原原表及表尾列宽')
    await hover(1, 0)
    control('add-col').click()
    await settle()
    const expanded = editorState.activeRaw
    ck(table().rows[0].cells.length === 4 && table().rows[1].cells[2].textContent.trim() === '小周' &&
      tableColWidths(expanded).join() === '120,0,140,100' && editorState.caretRaw === tableCellStart(expanded,1,1),
      '快速插列，宽度右移，光标进入新列', expanded)
    await hover(1, 1)
    control('col').click()
    option('删除当前列').click()
    await settle()
    ck(await read() === doc(src), '删除指定列恢复对齐与列宽', await read())
    await hover(1, 0)
    control('row').click()
    ck(option('向上移动').disabled, '首个数据行不能上移覆盖表头')
    option('向下移动').click()
    await settle()
    ck(await read() === doc([head,second,first,widths].join('\n')), '菜单下移只交换目标行')
    await doUndo()
    await settle()
    await hover(2, 2)
    pointer(control('col'), 'down', 1)
    const target = table().rows[1].cells[0]
    pointer(target, 'move', 1, .2)
    ck(live() && !live().querySelector('.table-drop').hidden, '跨列拖动显示目标左边界')
    pointer(target, 'up', 0, .2)
    await settle()
    const moved = await read()
    ck(moved.includes('| 数量 | 工序 | 负责人 |\n| ---: | :--- | :---: |') &&
      moved.includes('| 10 | 裁剪 | 小周 |') && moved.includes('mo-cols: 100,120,140'), '拖动列保留列宽和对齐', moved)
    await doUndo()
    ck(await read() === doc(src), '一次撤销还原拖动')
    await doRedo()
    await settle()
    ck(await read() === moved, '重做还原完整列移动')
    await hover(0, 0)
    control('row').click()
    ck(option('删除当前行').disabled && option('在上方插入行').disabled, '表头不可删、不可上插')
    const stale = option('在下方插入行')
    escape()
    stale.click()
    await settle()
    ck(!live() && await read() === moved, 'Esc 取消后旧控件不再生效')
    const t = table()
    tableState.cellRange = { table:t, index:1, r0:0, c0:0, r1:1, c1:1 }
    paintCellRange(t)
    pointer(t.rows[1].cells[1], 'move')
    ck(!live() && t.querySelectorAll('.md-cell-range').length === 4, '框选不显示行列按钮')
    clearCellRange()
    pointer(t.querySelector('.col-resize'), 'move')
    ck(!live(), '列宽手柄优先')
    await hover(1, 0)
    pointer(control('row'), 'down', 1)
    pointer(t.rows[2].cells[1], 'move', 1, .8)
    pointer(editorState.v.nodeAt(2).querySelector('p'), 'up')
    await settle()
    ck(!live() && await read() === moved, '拖行到表外松手不写入')
    await reset(src)
    const end = editorState.v.nodeAt(0).querySelector('table')
    const endCell = end.rows[1].cells[0]
    const rect = endCell.getBoundingClientRect()
    pointer(endCell, 'down', 1)
    for (const name of ['mousedown','mouseup']) endCell.dispatchEvent(new MouseEvent(name, {
      bubbles:true, cancelable:true, clientX:rect.left + 14, clientY:rect.top + 15, detail:1,
    }))
    await wait(65)
    pointer(endCell, 'move')
    ck(!!live() && !!document.querySelector('.object-tools[data-object="table"]'), '单击表格后对象条和行列入口共存')
    const clientX = rect.left + 15, clientY = end.getBoundingClientRect().bottom + 14
    const below = document.elementFromPoint(clientX, clientY)
    if (below) {
      pointer(below, 'move')
      pointer(below, 'down', 1)
      below.dispatchEvent(new MouseEvent('mousedown', { bubbles:true, cancelable:true, clientX, clientY }))
    }
    await wait(65)
    ck(editorState.atDocumentEnd && !live() && await read() === src, '表尾空白点击可续写，点击本身不改文稿')
    if (editorState.atDocumentEnd) {
      type('复核')
      await settle()
      ck(await read() === src + '\n\n复核', '续写不进入末格或列宽注释', await read())
    }
    await reset('<table><tr><th colspan="2">合并</th></tr><tr><td>甲</td><td>乙</td></tr></table>')
    const html = await until('#content .blk table td')
    pointer(html, 'move')
    ck(!live(), 'HTML 合并表沿用原有操作')
  } finally {
    escape()
    clearCellRange()
    await reset(original)
    if (activeBlock >= 0 && activeBlock < editorState.v.metaCount()) await activate(activeBlock, caretRaw)
    scroller.scrollTop = scroll
  }
}
