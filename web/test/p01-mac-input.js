import { editorState, selection, editTail } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { tableState } from '/src/editor/tables.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { cur } from '/src/documents/session.ts'
import { saveTab } from '/src/documents/save.ts'
import { replaceSpan } from '/src/editor/replace-selection.ts'
import { continueAtEnd } from '/src/editor/document-end.ts'

export async function run({ ck, reset, activate, wait, type, read, until }) {
  const settle = async () => {
    await editTail.get(cur().id)
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(65)
  }
  const expect = async (text, reason) => {
    await settle()
    const raw = await read()
    ck(raw === text, reason, [raw,text])
  }
  const key = key => proxy.ta.dispatchEvent(new KeyboardEvent('keydown', { key, code:key, bubbles:true, cancelable:true }))
  for (const fast of [true, false]) for (const viaInput of [true, false]) {
    const initial='首批送检明天上午\r\n\r\n等待工厂答复\r\n\r\n尾批留样三天。'
    await reset(initial)
    await activate(0,4)
    selection.spanSel={aBlock:2,aRaw:4,fBlock:0,fRaw:4}
    if (viaInput) type('8')
    else key('8')
    if (!fast) await settle()
    type('9')
    await expect('首批送检89三天。','跨段反选后连打 '+fast+' input='+viaInput)
    await doUndo()
    await expect(initial,'一次撤销恢复三段 '+fast)
    const span=selection.spanSel
    ck(span?.aBlock===2 && span.fBlock===0 && span.aRaw===4 && span.fRaw===4,'恢复原始反向选区 '+fast,span)
    await doRedo()
    await expect('首批送检89三天。','一次重做恢复完整连打 '+fast)
  }
  const mouse = (el, name) => {
    const r=el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent(name, { bubbles:true, cancelable:true, button:0,
      buttons:name==='mousedown'?1:0, clientX:r.left+r.width/2, clientY:r.top+r.height/2 }))
  }
  const raw='前段\r\n\r\n| 成衣 | 状态 | 数量 |\r\n|:---|:---:|---:|\r\n| 赤 | 已验 | 23 |\r\n| 蓝 | 等待 | 42 |\r\n| 青 | 已发 | 57 |\r\n<!-- mo-cols: 190,260,170 -->\r\n\r\n后段'
  for (const backwards of [true,false]) {
    await reset(raw)
    await activate(1,3)
    const table=editorState.v.nodeAt(1).querySelector('table')
    const cells=[table.rows[2].cells[1],table.rows[3].cells[2]]
    if(backwards)cells.reverse()
    // 刻意只给按下、松开，不发送 pointerover，以覆盖 WebKit 合并事件的路径。
    mouse(cells[0], 'mousedown')
    mouse(cells[1], 'mouseup')
    await wait(60)
    ck(!selection.spanSel && table.querySelectorAll('.md-cell-range').length===4 &&
      tableState.cellRange?.r1===(backwards?2:3), '跨格拖选不建立 Markdown 文字选区 '+backwards, table.innerText)
    ck(!key('7'),'矩形选择时拦住普通按键 '+backwards)
    type('8')
    await expect(raw,'输入事件不能把 57 误改成 578 '+backwards)
    ck(table.querySelectorAll('.md-cell-range').length===4 && proxy.ta.value===editorState.activeNorm,
      '保留四格选区和原文代理 '+backwards,proxy.ta.value)
    key('Backspace')
    type('7')
    await expect(raw.replace('等待 | 42',' 7| ').replace('已发 | 57',' | '), '清空四格并立即重写，保留三条原记录和列宽 '+backwards)
    await doUndo()
    await doUndo()
    await expect(raw,'连续撤销后逐字恢复 '+backwards)
    await doRedo()
    await expect(raw.replace('等待 | 42',' | ').replace('已发 | 57',' | '),'重做只清空矩形 '+backwards)
  }
  await reset(raw)
  await activate(1,3)
  const src=editorState.activeRaw
  selection.spanSel={aBlock:1,aRaw:src.indexOf('等待'),fBlock:1,fRaw:src.indexOf('57')+1}
  await replaceSpan('7')
  await expect(raw, '异常跨格文字选区不能写穿行列')
  const img='![样品](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==){width=84}'
  for (const doc of ['正文','原文\r\n\r\n末尾',img, raw.slice(0,-6)]) {
    await reset(doc)
    await continueAtEnd()
    type('6')
    type('7')
    const eol=doc.includes('\r')?'\r\n':'\n'
    await expect(doc+eol+eol+'67','文末连打新段')
    await doUndo()
    await expect(doc,'一次撤销移除整串和自动分隔符')
    await doRedo()
    await expect(doc+eol+eol+'67','重做一次恢复整串')
  }
  for(const fast of [false,true]){
    await reset('前段\n\n'+img+'\n\n后段')
    const image=await until('#content .blk img[data-image-align]')
    mouse(image,'mousedown')
    mouse(image,'mouseup')
    const button=await until('.object-tools [data-image-align="center"]')
    button.click()
    await settle()
    const undoing=doUndo()
    if(!fast) await undoing
    type('8')
    type('9')
    await undoing
    const final='前段\n\n'+img+'\n\n89\n\n后段'
    await expect(final,'撤销图片排版后直接续写不改宽度或相邻原文 '+fast)
    await saveTab(cur(),false)
    await expect(final,'保存保留图片与正文段界 '+fast)
    await doUndo()
    await expect('前段\n\n'+img+'\n\n后段','图片后连打整串一次撤销 '+fast)
  }
}
