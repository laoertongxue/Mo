import { invoke } from '@tauri-apps/api/core'
import { cur } from '/src/documents/session.ts'
import { closeTab, gotoTab } from '/src/documents/tabs.ts'
import { newDoc, openDoc } from '/src/documents/open.ts'
import { saveTab } from '/src/documents/save.ts'
import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { caretEl, scroller, srcMode } from '/src/app/dom.ts'
import { setViewMode } from '/src/editor/source.ts'
import { continueAtEnd } from '/src/editor/document-end.ts'
import { readPosition, forgetPosition, rememberPosition } from '/src/documents/position.ts'
import { configState } from '/src/settings/preferences.ts'
import { reopenClosedTab } from '/src/app/desktop.ts'
import { doUndo } from '/src/editor/history.ts'
import { preparePrintStage, groupPrintHeadings } from '/src/export/document.ts'

export async function run({ ck, wait, reset, activate, type }) {
  const path = cur().path
  const v = editorState.v
  const ta = proxy.ta
  const text = () => invoke('get_document_text', {tab: cur().id})
  const settle = async () => { await editorState.lastEdit; await v.whenSettled(); await wait(90) }
  // 仅测试实际打印布局的进出，不打开系统对话框。
  const checkPrinting = async input => {
    const start = input.selectionStart, end = input.selectionEnd
    const prep = await preparePrintStage()
    try {
      document.documentElement.dataset.nativePrint = '1'
      groupPrintHeadings(prep.stage)
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    } finally {
      delete document.documentElement.dataset.nativePrint
      prep.cleanup()
    }
    await settle()
    ck(document.activeElement === input && input.selectionStart === start && input.selectionEnd === end,
      '退出打印排版恢复焦点与选区 · ' + editorState.viewMode)
  }
  await reset('打印前的正文')
  await activate(0,3)
  await checkPrinting(ta)
  for (const mode of ['source','split']) {
    await setViewMode(mode)
    await settle()
    srcMode.focus()
    srcMode.setSelectionRange(1,4)
    await checkPrinting(srcMode)
  }
  await setViewMode('wysiwyg')
  await settle()
  const openAgain = async () => {
    if (!await closeTab(cur().id)) throw Error('关页失败')
    await openDoc(path,true)
    await settle()
    if (cur().path !== path) throw Error('打开错误的文稿')
  }
  const lines = Array.from({length:640},(_,i)=>'第'+i+'段　春😀江 '+'沿岸的灯光。'.repeat(2+i%18))
  const original = lines.join('\r\n\r\n')
  const i = 321
  const offset = lines[i].indexOf('江')
  await reset(original)
  await activate(i,offset)
  scroller.scrollTop = v.blockFrame(i).top-268
  await settle()
  const y = () => v.nodeAt(i)?.getBoundingClientRect().top
  const before = y()
  ck(await saveTab(cur(),false),'保存独立 CRLF 文稿')
  await openAgain()
  ck(Math.abs(y()-before)<3,'长稿重开恢复同一段屏幕高度',[before,y()])
  ck(editorState.activeBlock===i && editorState.caretRaw===offset && ta.selectionStart===offset &&
    document.activeElement===ta,'跨 emoji 的原始插入点和真实输入框对齐',[editorState.activeBlock,editorState.caretRaw,ta.selectionStart])
  type('验')
  await settle()
  lines[i]=lines[i].slice(0,offset)+'验'+lines[i].slice(offset)
  const edited=lines.join('\r\n\r\n')
  ck(await text()===edited,'重开不点击直接输入只修改目标段')
  await saveTab(cur(),false)
  await v.scrollToBlock(527)
  await settle()
  const reading = v.viewportBlock()
  const after = v.nodeAt(reading).getBoundingClientRect().top
  await openAgain()
  ck(v.viewportBlock()===reading && Math.abs(v.nodeAt(reading).getBoundingClientRect().top-after)<3 &&
    editorState.activeBlock===i && ta.selectionStart===offset+1,'远离光标阅读后，重开保留两个位置',[v.viewportBlock(),reading,editorState.activeBlock])
  const id=cur().id
  await newDoc()
  const blank=cur().id
  await gotoTab(id)
  await settle()
  ck(v.viewportBlock()===reading && editorState.activeBlock===i && ta.selectionStart===offset+1,
    '从空白标签切回长稿，短页高度不截断阅读位置')
  await closeTab(blank)
  // 不派发 beforeinput，覆盖恢复离屏落点后直接收到 input 的入口。
  type('返')
  await settle()
  const caret = caretEl.getBoundingClientRect()
  const viewport = scroller.getBoundingClientRect()
  const expected = lines.slice()
  expected[i] = expected[i].slice(0,offset+1)+'返'+expected[i].slice(offset+1)
  ck(await text()===expected.join('\r\n\r\n') && caret.height>0 && caret.top>=viewport.top &&
    caret.bottom<=viewport.bottom && editorState.activeBlock===i,'离屏仅收到 input，首字和光标回到可见位置')
  await doUndo()
  await settle()
  ck(await text()===edited,'离屏续写一次撤销后全文无损')
  await saveTab(cur(),false)
  await v.scrollToBlock(lines.length-1)
  await continueAtEnd()
  await settle()
  await openAgain()
  ck(editorState.atDocumentEnd && !cur().dirty && await text()===edited,'文末空白只恢复落点，不产生空行或脏标记')
  type('续')
  await settle()
  ck(await text()===edited+'\r\n\r\n续','恢复空白落点后首字单独成段')
  await saveTab(cur(),false)
  await setViewMode('source')
  const at = srcMode.value.indexOf('第277段')+2
  srcMode.focus()
  srcMode.setSelectionRange(at,at)
  srcMode.scrollTop=3300
  await settle()
  const top=srcMode.scrollTop
  await openAgain()
  ck(srcMode.selectionStart===at && Math.abs(srcMode.scrollTop-top)<3,'源码 CRLF 光标和滚动位置重开还原',[srcMode.selectionStart,at,srcMode.scrollTop,top])
  await setViewMode('wysiwyg')
  await settle()
  ck(editorState.activeBlock===277 && ta.selectionStart===2,'源码切回正文仍落在原字之间')
  await Promise.all([closeTab(cur().id),reopenClosedTab()])
  await settle()
  ck(cur()?.path===path && editorState.activeBlock===277 && ta.selectionStart===2,'快速连按关闭和重开恢复同一位置')
  const stored=readPosition(cur())
  ck(stored?.block===277 && stored.raw===2,'按规范路径读回独立坐标')
  const enabled=configState.prefs.recordRecent
  try {
    configState.prefs.recordRecent=false
    ck(!readPosition(cur()),'关闭最近记录时不读取落点')
    forgetPosition(path)
    rememberPosition()
  } finally { configState.prefs.recordRecent=enabled }
  ck(!readPosition(cur()),'删除最近记录后隐私模式不再保存落点')
}
