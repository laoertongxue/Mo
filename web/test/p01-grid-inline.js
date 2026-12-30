import { proxy } from '/src/editor/instance.ts'
import { drawSpan, clearSpan } from '/src/editor/selection.ts'
import { editorState, selection } from '/src/editor/session.ts'
import { tableState, paintCellRange } from '/src/editor/tables.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { saveTab } from '/src/documents/save.ts'
import { cur } from '/src/documents/session.ts'
import { setViewMode } from '/src/editor/source.ts'
import { srcMode } from '/src/app/dom.ts'
import { configState } from '/src/settings/preferences.ts'

export async function run({ ck, wait, activate, read, reset, type }) {
  const ta = proxy.ta
  const key = (key, opts = {}) => !ta.dispatchEvent(new KeyboardEvent('keydown',
    { key, code: key, bubbles:true, cancelable:true, ...opts }))
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(60)
  }
  const expect = async (text, label) => {
    await settle()
    const actual = await read()
    ck(actual === text, label, [actual, text])
  }
  const clip = (eventType, plain='', html='') => {
    const event = new Event(eventType, {bubbles:true,cancelable:true})
    const data = {'text/plain':plain, 'text/html':html}
    Object.defineProperty(event,'clipboardData',{value:{
      getData: key=>data[key] ?? '', setData: (key,value)=>{ data[key]=value }, items:[],
    }})
    ta.dispatchEvent(event)
    return {handled:event.defaultPrevented, plain:data['text/plain'], html:data['text/html']}
  }
  const confirmPaste = async (required = true) => {
    const button = document.querySelector('.modal-actions .confirm-action')
    if (required) ck(button?.textContent === '确认粘贴', '非空覆盖或扩展先确认')
    button?.click()
    await Promise.resolve()
  }
  const grid = () => [...editorState.v.nodeAt(1).querySelectorAll('tr')].map(r =>
    [...r.cells].map(c => c.innerText).join('/'))
  const select = (r0,c0,r1,c1) => {
    const table = editorState.v.nodeAt(1).querySelector('table')
    tableState.cellRange = {index:1,table,r0,c0,r1,c1}
    paintCellRange(table)
  }
  const before = '本周**交付**安排\n\n'
  const head = '| 工序 | 负责人 | 备注 |\n| --- | :---: | --- |\n'
  const tail = '\n<!-- mo-cols: 100,150,200 -->\n\n周五再确认。'
  const table = head + '| 裁剪 | 小周 | 周一 |\n| 缝制 | 小何 | 周二 |'
  const sample = before + table + tail
  const full = before + head + '| 检验 | 小李 | 上午 |\n| 包装 | 小王 | 下午 |\n| 发货 | 小林 | 次日 |' + tail
  const saved = configState.prefs.revealInlineMarks
  try {
    configState.prefs.revealInlineMarks = false
    await reset(sample)
    await activate(1,table.indexOf('小周'))
    key('Backspace')
    key('Backspace')
    type('新')
    await expect(sample.replace('小周','新小周'),'格首退格不删除分列符')
    await doUndo()
    await expect(sample,'格首退格没有多余的撤销帧')
    await activate(1,table.indexOf('裁剪')+2)
    key('Delete')
    key('Delete')
    await expect(sample,'格尾 Delete 保留相邻列')
    key('ArrowRight')
    ck(ta.selectionStart === table.indexOf('小周'),'右键跨过管道，进入下一个单元格正文',ta.selectionStart)
    key('ArrowLeft')
    ck(ta.selectionStart === table.indexOf('裁剪')+2,'左键从格首进入上一格末尾')
    const pasted = clip('paste','检验\t小李\t上午\r\n包装\t小王\t下午\r\n发货\t小林\t次日\r\n')
    await confirmPaste()
    ck(pasted.handled,'接管表格内多列粘贴')
    await expect(full,'三行三列粘贴补行且保留对齐、列宽和上下段')
    ck(grid().join('|')==='工序/负责人/备注|检验/小李/上午|包装/小王/下午|发货/小林/次日','真实表格内容顺序',grid())
    await doUndo()
    await expect(sample,'粘贴一步撤销')
    await doRedo()
    await expect(full,'粘贴一步重做')
    await activate(1,table.indexOf('小周'))
    select(2,2,1,1)
    const copied = clip('copy')
    ck(copied.handled && copied.plain==='小李\t上午\n小王\t下午' && copied.html.includes('<td>下午</td>'),'反向选区复制成 TSV 和 HTML',copied)
    key('Backspace')
    await expect(full.replace('小李','').replace('上午','').replace('小王','').replace('下午',''),'仅清空选中的四格')
    clip('paste',copied.plain,copied.html)
    await expect(full,'回贴复制的四格')
    select(1,1,2,2)
    const cut = clip('cut')
    ck(cut.handled && cut.plain===copied.plain,'剪切使用相同矩形')
    await settle()
    await doUndo()
    await expect(full,'剪切后一次撤销恢复整张表')
    await activate(1,ta.value.indexOf('次日'))
    clip('paste','A|B\t"上海\n杭州"\n\t尾部')
    await settle()
    await confirmPaste()
    await settle()
    const expanded = await read()
    ck(expanded.includes('A\\|B | 上海<br>杭州') && expanded.endsWith(tail) && grid().length===5 &&
      grid()[3].includes('A|B') && grid()[4]==='///尾部','补列、单元格换行、竖线和末尾空格', [expanded,grid()])
    await saveTab(cur(), false)
    await setViewMode('source')
    ck(srcMode.value===expanded,'保存后切源码，不丢数据')
    await setViewMode('wysiwyg')
    await reset(sample)
    await activate(1,table.indexOf('小何'))
    clip('paste','','<table><tr><td>张三</td><td>下午</td></tr></table>')
    await confirmPaste()
    await expect(sample.replace('小何 | 周二','张三 | 下午'),'纯 HTML 表格按格分发')
    await doUndo()
    await expect(sample,'撤销 HTML 表格粘贴后原文一致')
    await activate(1,table.indexOf('周一'))
    clip('paste','甲|乙\n补充')
    await expect(sample.replace('周一','甲\\|乙<br>补充周一'),'普通多行粘贴留在一格内')
    const multiline = ta.value
    const edge = multiline.indexOf('<br>')
    await activate(1,edge)
    key('ArrowRight')
    ck(ta.selectionStart===edge+4, '右键越过完整格内换行', ta.selectionStart)
    key('ArrowLeft')
    ck(ta.selectionStart===edge, '左键越过完整格内换行', ta.selectionStart)
    await reset('开头')
    await activate(0,2)
    key('Enter')
    await settle()
    type('/表格')
    key('Enter')
    const immediate = clip('paste','工序\t负责人\t备注\n裁剪\t小周\t周一')
    await settle()
    await confirmPaste(false)
    await settle()
    ck(immediate.handled && grid().join('|')==='工序/负责人/备注|裁剪/小周/周一','斜杠建表后不等待直接粘贴',await read())
    const src='本周**交付**安排'
    await reset(src)
    await activate(0,5)
    key('ArrowRight')
    key('ArrowRight')
    ck(ta.selectionStart===9,'两次右移从交字后到安字后',ta.selectionStart)
    key('ArrowLeft')
    key('Backspace')
    await expect('本周**交**安排','粗体右侧回删只删付字')
    key('Backspace')
    await expect('本周安排','粗体最后一字删除后没有空星号')
    await doUndo()
    await expect('本周**交**安排','撤销恢复格式与文字')
    await reset(src)
    await activate(0,8)
    key('Backspace')
    key('Backspace')
    await expect('本周安排','不等待回包连续回删不损伤标记')
    await reset('看[材料](https://example.org/a_(b))和`编号`')
    await activate(0, 1)
    key('Delete')
    await expect('看[料](https://example.org/a_(b))和`编号`','链接左侧删除不损坏地址')
    key('Delete')
    await expect('看和`编号`','删完链接文字同步移除链接语法')
    await activate(0,ta.value.length)
    key('Backspace')
    await expect('看和`编`','行内代码回删不损伤反引号')
    await reset('正文[未定义]')
    await activate(0,2)
    ck(!key('ArrowRight'),'字面方括号保留原始按键行为')
    await reset(src)
    await activate(0,8)
    ck(!key('Backspace',{isComposing:true}),'组字期间不接管退格')
    await expect(src,'组字期间保留原文')
    await reset('首批送检明天上午\n\n等待工厂答复\n\n尾批留样三天。')
    await activate(0,4)
    for (const backwards of [true,false]) {
      selection.spanSel = { aBlock:backwards ? 2 : 0,aRaw:4,fBlock:backwards ? 0 : 2,fRaw:4 }
      await drawSpan()
      const count = document.querySelector('#status-perf').innerText
      ck(count === '已选 16 字' && document.querySelectorAll('#overlay .md-sel').length >= 3,
        '跨段高亮和状态栏同步完成 ' + backwards, count)
      clearSpan()
      ck(!document.querySelector('#status-perf').innerText, '取消选区同步清空计数 ' + backwards)
    }
  } finally {
    configState.prefs.revealInlineMarks = saved
  }
}
