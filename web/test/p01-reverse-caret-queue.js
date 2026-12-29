// 由原生验收入口传入隔离文稿。仅发代理输入事件，不访问系统剪贴板。
import { editorState, selection } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { replaceSpan } from '/src/editor/replace-selection.ts'

export async function run({ ck, wait, reset, activate, read, type }) {
  const ta = proxy.ta
  const raw = '甲A\r\n\r\n中间😀\r\n\r\nB乙'
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(40)
  }
  const paste = text => {
    const event = { bubbles: true, inputType: 'insertFromPaste', data: text }
    ta.dispatchEvent(new InputEvent('beforeinput', { ...event, cancelable: true }))
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end')
    ta.dispatchEvent(new InputEvent('input', event))
  }
  const compose = (name, data) => ta.dispatchEvent(new CompositionEvent(name, { bubbles: true, data }))
  for (const backward of [true, false]) {
    const dir = backward ? '反向' : '正向'
    const focus = backward ? 0 : 2
    const prepare = async (whole = false) => {
      await reset(raw)
      const left = whole ? 0 : 1, right = whole ? 2 : 1
      const fRaw = backward ? left : right
      await activate(focus, fRaw)
      selection.spanSel = { aBlock: 2 - focus, aRaw: backward ? right : left, fBlock: focus, fRaw }
      await replaceSpan(whole ? '' : '旧')
      await settle()
    }
    await prepare()
    const undo = doUndo()
    paste('贴')
    const at = ta.selectionStart
    compose('compositionstart', '')
    ta.setRangeText('hao', at, at, 'end')
    compose('compositionupdate', 'hao')
    await undo
    ck(ta.value === '甲旧贴hao乙', dir + '撤销回包期间原生预编辑不被重写', ta.value)
    ta.setRangeText('好', at, at + 3, 'end')
    compose('compositionend', '好')
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromComposition', data: '好' }))
    type('B')
    await settle()
    ck(await read() === '甲贴好B乙' && ta.selectionStart === 4 && !selection.spanSel,
      dir + '撤销、粘贴、组字和英文连打', [await read(), ta.selectionStart])
    await Promise.all([doUndo(), doUndo(), doUndo()])
    await settle()
    const span = selection.spanSel
    ck(await read() === raw && span?.aBlock === 2 - focus && span.fBlock === focus && span.aRaw === 1 && span.fRaw === 1,
      dir + '三次撤销后还原原始跨段范围', [await read(), span])

    await prepare()
    const undoing = doUndo()
    const redoing = doRedo()
    await undoing
    type('旧')
    await redoing
    await settle()
    ck(await read() === '甲旧旧乙' && ta.selectionStart === 3 && !selection.spanSel,
      dir + '撤销重做回包之间输入相同字', [await read(), ta.selectionStart])

    await prepare(true)
    ck(await read() === '', dir + '跨段删空', await read())
    const restoring = doUndo()
    paste('贴')
    await restoring
    await settle()
    ck(await read() === '贴' && ta.selectionStart === 1 && !selection.spanSel,
      dir + '空文稿撤销后无间隔粘贴', [await read(), ta.selectionStart])
  }
}
