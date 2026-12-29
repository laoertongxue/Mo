import { editorState, editTail } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { cur } from '/src/documents/session.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { saveTab } from '/src/documents/save.ts'
import { setReadOnly } from '/src/editor/modes.ts'
import { moveBlock } from '/src/editor/blocks.ts'
import { scroller, caretEl } from '/src/app/dom.ts'
import { activateAt } from '/src/editor/activation.ts'

export async function run({ck,wait,until,reset,activate,read,type}) {
  const ta=proxy.ta, v=editorState.v
  const settle=async()=>{
    await editTail.get(cur().id)
    await editorState.lastEdit
    await v.whenSettled()
    await wait(75)
  }
  const expect=async(text,label)=>{
    await settle()
    const actual=await read()
    ck(actual===text,label,[actual.slice(0,160),text.slice(0,160)])
  }
  const raw='收到面料。\n\n样衣送检。\n\n安排装车。'
  const grip=i=>v.nodeAt(i).querySelector('.blk-grip')
  const menu=async i=>{
    const el=grip(i)
    el.click()
    await until('#ctx-menu:not([hidden]) .ctx-item')
  }
  const pick=name=>{
    const item=[...document.querySelectorAll('#ctx-menu .ctx-item')].find(b=>b.textContent.startsWith(name))
    if(!item)throw Error('缺少 '+name)
    item.click()
  }
  const key=(key,opts={})=>ta.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,bubbles:true,cancelable:true,...opts}))
  await reset(raw)
  await menu(1)
  ck(!!v.nodeAt(1).classList.contains('block-picked'),'段落操作只高亮命中段')
  pick('复制一份')
  await expect(raw.replace('样衣送检。','样衣送检。\n\n样衣送检。'),'复制一份保留原段和相邻文字')
  await doUndo()
  await expect(raw,'撤销副本')
  await menu(1)
  pick('转换为')
  pick('标题 2')
  await expect(raw.replace('样衣送检。','## 样衣送检。'),'通过段落把手转换标题')
  await doUndo()
  await settle()
  await menu(1)
  pick('删除此块')
  await expect('收到面料。\n\n安排装车。','删除整段')
  await doUndo()
  await expect(raw,'一次撤销段落删除')
  await menu(1)
  pick('下方插入段落')
  type('复验')
  await expect(raw.replace('安排装车。','复验\n\n安排装车。'),'下方插段后立即输入')
  await reset(raw)
  await menu(1)
  pick('上方插入段落')
  await settle()
  await saveTab(cur(),false)
  type('保存后')
  await expect(raw.replace('样衣送检。','保存后\n\n样衣送检。'),'上方插段保存后续写')
  await reset(raw)
  await activate(1,2)
  key('ArrowDown',{altKey:true})
  type('已')
  await expect('收到面料。\n\n安排装车。\n\n样衣已送检。','移位后立即输入保留段内偏移')
  await doUndo()
  await doUndo()
  await expect(raw,'连续撤销移位和续写')
  await doRedo()
  await expect('收到面料。\n\n安排装车。\n\n样衣送检。','重做移位')
  await reset(raw)
  const pointer=(node,kind,y,x=600)=>node.dispatchEvent(new PointerEvent(kind,{pointerId:3,button:0,clientX:x,clientY:y,bubbles:true,cancelable:true}))
  const start=grip(2)
  const above=v.nodeAt(0).getBoundingClientRect()
  const x=above.left+35
  pointer(start,'pointerdown',start.getBoundingClientRect().top+5,x)
  pointer(window,'pointermove',above.top+1,x)
  await wait(45)
  ck(!!document.querySelector('.block-drop-line:not([hidden])'),'上拖时落点提示线可见')
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true,bubbles:true}))
  pointer(window,'pointerup',above.top+1,x)
  await expect(raw,'拖动 Esc 取消不改稿')
  pointer(start,'pointerdown',start.getBoundingClientRect().top+5,x)
  pointer(window,'pointermove',above.top+1,x)
  pointer(window,'pointerup',above.top+1,x)
  await expect('安排装车。\n\n收到面料。\n\n样衣送检。','上拖至首段之前')
  await setReadOnly(true)
  await moveBlock(2,0)
  await expect('安排装车。\n\n收到面料。\n\n样衣送检。','只读不移动段落')
  await setReadOnly(false)
  const head=Array.from({length:320},(_,i)=>'档案'+i+'  '+'核对样衣的尺寸和数量。'.repeat(1+i%5))
  const body=head.join('\r\n\r\n')
  await reset(body)
  await activate(200,head[200].length)
  const host=scroller.getBoundingClientRect()
  const y=()=>caretEl.getBoundingClientRect().top
  scroller.scrollTop+=y()-(host.bottom-98)
  await wait(120)
  const oldY=y()
  const oldScroll=scroller.scrollTop
  key('Enter')
  await settle()
  ck(y()>host.top+host.height/2&&y()<host.bottom&&Math.abs(scroller.scrollTop-oldScroll)<host.height/3,
    '长稿下沿按回车不跳顶部',[oldY,y(),oldScroll,scroller.scrollTop])
  type('补充')
  key('Enter')
  type('核验')
  key('Enter')
  type('结束')
  await settle()
  const edited=head.slice()
  edited.splice(201,0,'补充','核验','结束')
  await expect(edited.join('\r\n\r\n'),'长文连续回车保留前后原文和 CRLF')
  ck(y()>host.top+host.height/2&&y()+15<=host.bottom,'连续输入后光标可见且不贴底',y())
  const target=v.nodeAt(201).querySelector('p').getBoundingClientRect()
  const click=activateAt(201,target.left+16,target.top+10)
  type('实')
  await click
  edited[201]='补实充'
  await expect(edited.join('\r\n\r\n'),'快速点回前段立即输入，首字不串入旧段')
  const prior=y()
  await saveTab(cur(),false)
  await settle()
  ck(Math.abs(y()-prior)<3&&document.activeElement===ta,'保存未改变插入点或焦点',[prior,y()])
  await doUndo()
  await settle()
  edited[201]='补充'
  await expect(edited.join('\r\n\r\n'),'撤销只影响点击后的首字')
  await doRedo()
  await settle()
  ck(Math.abs(y()-prior)<4,'重做不跳屏',[prior,y()])
}
