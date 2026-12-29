// 隔离文稿上验证撤销返回与中文组字的先后次序。粘贴只使用合成事件。
import { editorState, selection } from '/src/editor/session.ts'
import { drawSpan } from '/src/editor/selection.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'

export async function run({ck,wait,until,reset,activate,read,type}) {
  const ta = proxy.ta
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(50)
  }
  const raw = '序😀\r\n\r\n甲同\r\n\r\n中间\r\n\r\n同乙\r\n\r\n尾'
  const expected = text => '序😀\r\n\r\n甲' + text + '乙\r\n\r\n尾'
  const compose = (name, data = '') => ta.dispatchEvent(new CompositionEvent(name, {bubbles:true, data}))
  const paste = text => {
    const e = new Event('paste', {bubbles:true, cancelable:true})
    Object.defineProperty(e, 'clipboardData', {value: {items:[], getData: kind => kind === 'text/plain' ? text : ''}})
    ta.dispatchEvent(e)
    return e.defaultPrevented
  }

  for (const backward of [true, false]) {
    const dir = backward ? '反向' : '正向'
    const focus = backward ? 1 : 3
    const restored = () => {
      const s = selection.spanSel
      return s?.aBlock === 4 - focus && s.fBlock === focus && s.aRaw === 1 && s.fRaw === 1 &&
        editorState.activeBlock === focus && ta.selectionStart === 1 && ta.selectionEnd === 1
    }
    await reset(raw)
    await activate(focus, 1)
    selection.spanSel = {aBlock:4-focus, aRaw:1, fBlock:focus, fRaw:1}
    await drawSpan()
    type('同')
    await settle()
    ck(await read() === expected('同') && ta.selectionStart === 2, dir + '跨段同字替换', [await read(),ta.value])

    // 在同一个 JS 回合中开启组字，确保撤销结果到达时输入法仍持有预编辑串。
    const markDuringUndo = async () => {
      const undoing = doUndo()
      compose('compositionstart')
      compose('compositionupdate', 'tong')
      ta.setRangeText('tong', ta.selectionStart, ta.selectionEnd, 'end')
      ta.dispatchEvent(new InputEvent('input', {bubbles:true, data:'tong', inputType:'insertCompositionText', isComposing:true}))
      await undoing
      ck(await read() === raw && proxy.ime.isComposing && ta.value === '甲同tong乙',
        dir + '撤销返回不改预编辑串', [ta.value,await read()])
    }
    await markDuringUndo()
    ta.setRangeText('同', 2, 6, 'end')
    compose('compositionend', '同')
    ta.dispatchEvent(new InputEvent('input', {bubbles:true, data:'同', inputType:'insertFromComposition'}))
    type('A')
    await settle()
    ck(await read() === expected('同A') && !selection.spanSel && ta.selectionStart === 3 && ta.selectionEnd === 3,
      dir + '确认同字后立即输入英文只替换一次', [await read(),ta.value,ta.selectionStart])

    await doUndo()
    await settle()
    ck(await read() === expected('同') && ta.selectionStart === 2, dir + '单独撤销英文', await read())
    await markDuringUndo()
    compose('compositionupdate')
    compose('compositionend')
    await settle()
    ck(await read() === raw && restored() && !!document.querySelector('#overlay .md-sel'),
      dir + '取消组字恢复跨段选区和焦点', [await read(),selection.spanSel,ta.selectionStart])
    ck(paste('同贴同'), dir + '原选区接管粘贴')
    type('X')
    await settle()
    ck(await read() === expected('同贴同X') && ta.selectionStart === 5 && !selection.spanSel,
      dir + '粘贴后紧跟英文不覆盖相邻同字', [await read(),ta.value,ta.selectionStart])
    await Promise.all([doUndo(),doUndo()])
    await settle()
    ck(await read() === raw && restored(), dir + '连续撤销恢复原始方向', [await read(),selection.spanSel])
    await Promise.all([doRedo(),doRedo()])
    await settle()
    ck(await read() === expected('同贴同X') && ta.selectionStart === 5 && !selection.spanSel,
      dir + '连续重做落在英文后', [await read(),ta.value,ta.selectionStart])
  }
}
