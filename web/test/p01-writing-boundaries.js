import { editorState, selection, editTail } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { cur } from '/src/documents/session.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { searchPanel, openSearch, closeSearchPanel } from '/src/editor/search.ts'
import { scroller, caretEl } from '/src/app/dom.ts'
import { saveTab } from '/src/documents/save.ts'

export async function run({ ck, wait, reset, activate, type, read }) {
  const ta = proxy.ta
  const settle = async () => {
    await editorState.lastEdit
    await editTail.get(cur().id)
    await editorState.v.whenSettled()
    await wait(45)
  }
  const check = async (expected, label) => {
    await settle()
    const raw = await read()
    ck(raw === expected, label, [raw.slice(0,115),expected.slice(0,115)])
  }
  const key = key => ta.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,cancelable:true,bubbles:true}))
  const put = (text, inputType='insertText') => {
    const event = {inputType, data:text, bubbles:true}
    if (!ta.dispatchEvent(new InputEvent('beforeinput',{...event,cancelable:true}))) return
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end')
    ta.dispatchEvent(new InputEvent('input',event))
  }
  for (const fast of [false,true]) {
    const original = '前段\r\n\r\n今天完成首批**复核**\r\n\r\n后段'
    await reset(original)
    await activate(1,'今天完成首批**复核**'.length)
    key('Enter')
    if (!fast) await settle()
    type('8')
    type('9')
    const filled = original.replace('后段','89\r\n\r\n后段')
    await check(filled,'加粗段末回车连打 '+fast)
    await doUndo()
    await check(original.replace('后段','\u200b\r\n\r\n后段'),'一步撤销去掉完整输入，保留回车 '+fast)
    await doRedo()
    await check(filled,'一步重做恢复整串 '+fast)
  }
  for (const backwards of [true,false]) for (const from of ['42','数量']) {
    const doc = '第一段\r\n\r\n确认 '+from+' 箱\r\n\r\n第二段'
    await reset(doc)
    await activate(1,3)
    ta.setSelectionRange(3,5,backwards?'backward':'forward')
    put('4')
    put('5')
    await check(doc.replace(from,'45'),'相同或不同首位替换 '+from+' '+backwards)
    await doUndo()
    await check(doc,'一步撤销恢复整个原选区 '+from+' '+backwards)
    const s = selection.spanSel
    ck(s?.aRaw===(backwards?5:3) && s?.fRaw===(backwards?3:5),'还原选区方向 '+backwards,s)
    await doRedo()
    await check(doc.replace(from,'45'),'重做完整的 45 '+backwards)
  }
  await reset('原文42')
  await activate(0,2)
  ta.setSelectionRange(2,4)
  put('8','insertFromPaste')
  await settle()
  type('9')
  await settle()
  await doUndo()
  await check('原文8','粘贴替换后紧跟键入仍能单独撤销')
  const left='第二批**加急**', right='**交货**今天发出'
  const pair=left+'\r\n\r\n'+right
  for (const back of [true,false]) {
    await reset(pair)
    await activate(back?1:0,back?2:left.length-2)
    key(back?'Backspace':'Delete')
    await check('第二批**加急交货**今天发出','在样式边界合段 '+back)
    type('5')
    await check('第二批**加急5交货**今天发出','在合并点继续加粗 '+back)
    await doUndo()
    await doUndo()
    await check(pair,'撤销合并保留两段样式与行尾 '+back)
  }
  const lines=Array.from({length:400},(_,i)=>'第'+(i+1)+'条　请仓库复核包装原件，明天再确认。')
  for (const eol of ['\n','\r\n']) {
    const list=['- 裁片已到厂','- 复核装箱','  - 留样','- 等待回执'].join(eol)
    await reset(list)
    await activate(0,list.indexOf('装箱')+2)
    key('Enter')
    await settle()
    for (const n of '234') {
      type(n)
      await settle()
      const row=editorState.v.nodeAt(0).querySelectorAll('li')[3]
      const r=document.createRange()
      r.selectNodeContents(row)
      const box=r.getBoundingClientRect()
      const cursor=caretEl.getBoundingClientRect()
      ck(Math.abs(cursor.left-box.right)<3 && Math.abs(cursor.top-box.top)<6,
        '子树后新增同级行，光标在数字末尾 '+row.textContent,[cursor.left,box.right,cursor.top,box.top,editorState.caretRaw,ta.selectionStart,row.outerHTML])
    }
    await check(list.replace('- 等待回执','- 234'+eol+'- 等待回执'),'列表子树与顺序不变')
  }
  const raw = '确认 42 箱\r\n\r\n'+lines.join('\r\n\r\n')
  await reset(raw)
  await activate(0,5)
  const panel = searchPanel.get()
  for (const index of [307,116]) {
    panel.input.value=String(index)
    await openSearch()
    ck(document.activeElement===panel.input && editorState.activeBlock===index,'跳转时查找框仍有焦点 '+index)
    closeSearchPanel()
    put('6')
    await check(raw.replace('第'+index+'条','第6'+index+'条'),'退出后首键只改命中段 '+index)
    await saveTab(cur(),false)
    await settle()
    const rect=caretEl.getBoundingClientRect()
    const box=scroller.getBoundingClientRect()
    ck(rect.height>0 && rect.top>=box.top && rect.bottom<=box.bottom && editorState.activeBlock===index,
      '快速输入并保存后光标与命中仍在屏内 '+index,[rect,box])
    await doUndo()
    await check(raw,'撤销后 400 条逐字还原 '+index)
  }
}
