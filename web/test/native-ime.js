// npm run test:writing -- --manual-ime。只输出验收结果，不上传输入内容或按键。
import { invoke } from '@tauri-apps/api/core'
import { cur } from '/src/documents/session.ts'
import { welcomeState } from '/src/app/welcome.ts'
import { activateBlock } from '/src/editor/activation.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { editorState } from '/src/editor/session.ts'

export async function checkIme(path, rounds = 1, assist = false) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const finish = body => fetch('/writing-result', { method: 'POST', body })
  try {
    while (!welcomeState.shellReady || !cur()?.path) await wait(100)
    if (cur().path !== path) throw Error()
    const tab = cur().id
    const initial = '春江潮水。'
    const read = () => invoke('get_document_text', { tab })
    await editorState.v.whenSettled()
    await activateBlock(0, await invoke('get_block_source', { tab, index: 0 }), 2)
    // 对照框不接编辑器的键盘处理，便于区分输入法模式与正文代理行为。
    const control = document.createElement('textarea')
    control.setAttribute('aria-label', '原生输入对照')
    control.placeholder = '普通文本框对照（可选）'
    control.style.cssText = 'position:fixed;bottom:105px;left:40%;width:280px;height:40px;z-index:9999'
    const status = document.createElement('output')
    status.style.cssText = 'position:fixed;bottom:155px;left:40%;z-index:9999'
    if (!assist) document.body.append(control, status)
    let marked = false
    control.addEventListener('compositionstart', e => { marked = e.isTrusted })
    control.addEventListener('compositionend', e => {
      if (marked && e.isTrusted) status.textContent = '对照框收到系统组字确认'
      marked = false
    })
    control.addEventListener('input', e => {
      if (!marked && e.isTrusted && /^[a-z ]+$/.test(control.value)) status.textContent = '对照框英文直通'
    })
    const hint = document.createElement('div')
    document.body.append(hint)
    const steps = [
      '切到中文输入法，在「春江」后输入 nihao，选中「你好」',
      '确认上屏后，按 ⌘Z 撤销',
      '按 ⇧⌘Z 重做，等提示变为 4/4 后再输入',
      '输入 ni，在候选出现时按 Esc 取消组字',
    ]
    let step = 0, composing = false, ended = false, version = 0, historyKey = false
    let round = 1
    hint.style.cssText = 'position:fixed;inset:auto 26px 46px;z-index:9999;background:#086448;color:white;padding:16px 20px;border-radius:10px;pointer-events:none;text-align:center;font-size:17px'
    const progress = () => fetch('/writing-progress', {method:'POST',body:JSON.stringify({
      visible:document.visibilityState, focused:document.hasFocus(), body:document.activeElement===proxy.ta,
      hint:hint.getBoundingClientRect().height>0, round, step, composing, ended,
    })})
    const show = () => {
      hint.textContent = '墨 · 中文输入验证　' + (assist ? (step === 0 ? '1/2　' : '2/2　') : (step + 1) + '/4　') + steps[step]
      void progress()
    }
    window.addEventListener('focus',progress)
    document.addEventListener('visibilitychange',progress)
    setInterval(progress,5000)
    document.title = '墨 · 中文输入验证'
    show()
    const edited = '春江你好潮水。'
    const check = async e => {
      if (!e.isTrusted || cur()?.id !== tab) return
      if (e.type === 'keydown' && (step === 1 || step === 2)) {
        historyKey = e.metaKey && e.code === 'KeyZ' && e.shiftKey === (step === 2)
      }
      const seq = ++version
      if (e.type === 'compositionstart') {
        composing = true
        ended = false
      }
      if (e.type === 'compositionend' && composing) {
        composing = false
        ended = true
      }
      if (composing) return
      await wait(300)
      if (version !== seq) return
      await editorState.lastEdit
      const text = await read()
      if (version !== seq || cur()?.id !== tab) return
      if (step === 0 && !ended && text !== initial) {
        hint.textContent = '未收到完整组字事件，请撤销后确认输入法已切到中文'
        return
      }
      if (assist && (step === 1 || step === 2)) return
      if ((step === 1 || step === 2) && !historyKey) return
      if (text !== [edited, initial, edited, edited][step] || ((step === 0 || step === 3) && !ended)) return
      ended = false
      historyKey = false
      if (assist && step === 0) {
        step = 1
        hint.textContent = '已确认中文，正在自动验证撤销、重做，请稍候…'
        await doUndo()
        if (await read() !== initial) throw Error('undo failed')
        step = 2
        await doRedo()
        if (await read() !== edited) throw Error('redo failed')
        await editorState.v.whenSettled()
        await activateBlock(0, edited, 4)
        step = 3
        show()
        return
      }
      if (++step === steps.length && round < rounds) {
        // 每轮重新获取代理焦点，恢复初始内容后才允许下一轮。
        await doUndo()
        if (await read() !== initial) throw Error('reset failed')
        control.focus()
        await activateBlock(0, initial, 2)
        if (document.activeElement !== proxy.ta) throw Error('focus failed')
        round++
        step = 0
        show()
      } else if (step === steps.length) {
        hint.textContent = rounds + ' 轮真实组字验收通过'
        await wait(1700)
        await finish('PASS native IME commit, undo, redo, cancel')
      } else {
        show()
      }
    }
    for (const name of ['compositionstart', 'compositionend', 'input', 'keydown']) {
      proxy.ta.addEventListener(name, e => check(e).catch(() => finish('FAIL native IME check')), true)
    }
  } catch {
    await finish('FAIL native IME setup')
  }
}
