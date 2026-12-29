// 同一篇隔离文稿在 WKWebView 的键盘、组字、撤销队列及 Rust 端文本之间回读。
import { editorState, selection } from '/src/editor/session.ts'
import { drawSpan, navTail, clearSpan } from '/src/editor/selection.ts'
import { proxy } from '/src/editor/instance.ts'
import { caretEl, srcMode } from '/src/app/dom.ts'
import { setViewMode } from '/src/editor/source.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { cur } from '/src/documents/session.ts'
import { saveTab } from '/src/documents/save.ts'
import { statusState } from '/src/app/status.ts'

export async function run({ck,wait,reset,activate,read,type}) {
  const ta = proxy.ta
  const key = (key, extra = {}) => ta.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, cancelable:true, key, ...extra }))
  const event = (type, data = '') => ta.dispatchEvent(new CompositionEvent(type, { bubbles:true, data }))
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(60)
  }
  const line = '第二段：AI Agent 处理 12 个任务。'
  for (const [name, text, at, tail] of [
    ['end', line, line.length, ''], ['middle', '甲乙', 1, '乙'],
    ['before next', '甲😀\n\n后文', 3, '\n\n后文'], ['CRLF', '甲😀\r\n\r\n后文', 3, '\r\n\r\n后文'],
  ]) {
    await reset(text)
    await activate(0, at)
    const eol = text.includes('\r') ? '\r\n' : '\n'
    const prefix = text.slice(0,at) + '\\' + eol
    const before = caretEl.getBoundingClientRect()
    key('Enter', {shiftKey:true})
    await settle()
    const box = caretEl.getBoundingClientRect()
    const block = editorState.v.nodeAt(0)
    ck(await read() === prefix + tail && box.height > 0 && box.top > before.top + 10 &&
      !block.innerText.includes('\\') && ta.selectionStart === at + 2,
      'P0-01 hard break on new visual line ' + name, [before,box,block.innerHTML,ta.value,ta.selectionStart])
    if (name === 'end') {
      const t = cur()
      ck(await saveTab(t,false) && await read() === prefix, 'P0-01 no placeholder on disk')
      await activate(0,0)
      const p = editorState.v.nodeAt(0).querySelector('p')
      for (const evt of ['mousedown','mouseup']) p.dispatchEvent(new MouseEvent(evt, {
        bubbles:true, cancelable:true, clientX:box.left+85, clientY:box.top+5, detail:1,
      }))
      await wait(65)
      ck(ta.selectionStart === at+2, 'P0-01 click empty continuation after leaving and saving', ta.selectionStart)
    }
    type('123')
    await settle()
    ck(await read() === prefix + '123' + tail, 'P0-01 paused input ' + name, await read())
    await doUndo()
    await settle()
    ck(await read() === prefix + tail && ta.selectionStart === at + 2, 'P0-01 undo keeps continuation ' + name)
    key('Backspace')
    await settle()
    ck(await read() === text, 'P0-01 backspace removes one complete break ' + name, await read())
  }
  await reset('甲\r\n\r\n乙')
  await setViewMode('split')
  await activate(0,1)
  key('Enter',{shiftKey:true})
  type('你')
  type('好')
  await settle()
  ck(await read() === '甲\\\r\n你好\r\n\r\n乙' && srcMode.value === '甲\\\n你好\n\n乙',
    'P0-01 split fast typing CRLF', [await read(),srcMode.value])
  await setViewMode('wysiwyg')

  const raw = '甲A\r\n\r\n中间\r\n\r\nB乙'
  for (const reverse of [true,false]) {
    await reset(raw)
    const focus = reverse ? 0 : 2
    await activate(focus,1)
    selection.spanSel = {aBlock:2-focus,aRaw:1,fBlock:focus,fRaw:1}
    await drawSpan()
    const count = statusState.selectionChars
    type('；')
    await settle()
    ck(await read() === '甲；乙', 'P0-04 cross paragraph replace ' + reverse, await read())
    await doUndo()
    await settle()
    const s = selection.spanSel
    ck(await read() === raw && s?.aBlock === 2-focus && s?.fBlock === focus && s.aRaw === 1 && s.fRaw === 1 &&
      statusState.selectionChars === count && count > 0 && !!document.querySelector('#overlay .md-sel'),
      'P0-04 undo restores direction and painted selection ' + reverse, [s,statusState.selectionChars,count])
    type('改')
    await settle()
    ck(await read() === '甲改乙', 'P0-04 immediately replace restored selection ' + reverse, await read())
    await doUndo()
    await doRedo()
    await settle()
    ck(!selection.spanSel && await read() === '甲改乙', 'P0-04 redo collapses selection ' + reverse)
    const undoing = doUndo()
    type('再')
    await undoing
    await settle()
    ck(await read() === '甲再乙', 'P0-04 queued first new input replaces original range ' + reverse, await read())
  }
  await reset('甲A\n\nB乙')
  await activate(1,0)
  key('ArrowLeft',{shiftKey:true})
  await navTail
  await drawSpan()
  type('X')
  await settle()
  await doUndo()
  await settle()
  ck(selection.spanSel?.aBlock === 1 && selection.spanSel.fBlock === 0 && await read() === '甲A\n\nB乙',
    'P0-04 actual Shift+Left range undo', selection.spanSel)
  clearSpan()

  await reset('甲乙')
  await activate(0,2)
  key('Enter',{shiftKey:true})
  await settle()
  const anchor = ta.getBoundingClientRect()
  const mark = (text) => {
    event('compositionstart')
    event('compositionupdate',text)
    ta.setRangeText(text,ta.selectionStart,ta.selectionEnd,'end')
    ta.dispatchEvent(new InputEvent('input',{data:text,inputType:'insertCompositionText',isComposing:true,bubbles:true}))
  }
  mark('ni')
  await wait(40)
  ck(proxy.ime.isComposing && document.querySelector('.md-ime-preedit').textContent === 'ni' &&
    Math.abs(ta.getBoundingClientRect().top - anchor.top)<2 && await read() === '甲乙\\\n', 'P0-07 marked input stays on new line')
  event('compositionupdate','')
  event('compositionend','')
  await settle()
  ck(!proxy.ime.isComposing && await read() === '甲乙\\\n' && ta.selectionStart === 4,
    'P0-07 cancel after empty marked update', [ta.value,await read()])
  for (const [pinyin,han] of [['ni','你'],['hao','好'],['ma','吗']]) {
    const at = ta.selectionStart
    mark(pinyin)
    ta.setRangeText(han,at,at+pinyin.length,'end')
    event('compositionend',han)
    ta.dispatchEvent(new InputEvent('input',{bubbles:true,data:han,inputType:'insertFromComposition'}))
  }
  type('A')
  await settle()
  ck(await read() === '甲乙\\\n你好吗A', 'P0-07 continuous confirmations and immediate ASCII', await read())
  await doUndo()
  await doUndo()
  await settle()
  ck(await read() === '甲乙\\\n你好', 'P0-07 IME undo boundaries', await read())
  key('Z',{code:'KeyZ',metaKey:true,shiftKey:true})
  await settle()
  key('Z',{code:'KeyZ',metaKey:true,shiftKey:true})
  await settle()
  ck(await read() === '甲乙\\\n你好吗A', 'P0-07 IME redo boundaries', await read())
}
