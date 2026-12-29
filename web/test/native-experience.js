import { invoke } from '@tauri-apps/api/core'
import { cur } from '/src/documents/session.ts'
import { welcomeState } from '/src/app/welcome.ts'
import { applyDocumentText } from '/src/documents/history.ts'
import { activateBlock } from '/src/editor/activation.ts'
import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { beginEmptyEdit } from '/src/editor/typing.ts'
import { setViewMode } from '/src/editor/source.ts'
import { clearSpan } from '/src/editor/selection.ts'

export async function runExperience(path, filter) {
  const results = []
  let active = 'startup'
  const progress = setInterval(() => fetch('/writing-progress', {
    method: 'POST', body: JSON.stringify([active,document.visibilityState,results.length,results.at(-1)?.slice(0,100)])
  }), 4000)
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
  const ck = (ok,label,detail='')=>results.push((ok?'PASS ':'FAIL ')+label+(ok?'':' '+JSON.stringify(detail)))
  const until = async selector => {
    for (let i=0;i<100;i++) {
      const el = document.querySelector(selector)
      if (el) return el
      await wait(25)
    }
    throw Error('未出现 '+selector)
  }
  try {
    while (!welcomeState.shellReady || !cur()?.path) await wait(50)
    const t = cur()
    if (t.path !== path) throw Error('不是临时对照文稿')
    const tab = t.id
    const read = () => invoke('get_document_text',{tab})
    const activate = async (index=0,pos=0) => {
      if (t !== cur()) throw Error('意外切换文档')
      await editorState.v.scrollToBlock(index)
      await activateBlock(index,await invoke('get_block_source',{tab,index}),pos)
      await wait(60)
    }
    const reset = async (text='临时文稿')=>{
      if (t !== cur()) throw Error('意外切换文档')
      await editorState.lastEdit
      clearSpan()
      await applyDocumentText(t,text)
      await editorState.v.whenSettled()
      if (editorState.v.metaCount()) await activate()
      else beginEmptyEdit()
    }
    const type = text=>{
      const el = proxy.ta
      el.setRangeText(text,el.selectionStart,el.selectionEnd,'end')
      el.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}))
    }
    const suites = import.meta.glob('./p01-*.js')
    for (const id of filter) {
      active = id
      try {
        if (t !== cur()) throw Error('意外切换文档')
        await setViewMode('wysiwyg')
        const suite = await suites['./p01-'+id+'.js']()
        const before = results.length
        await suite.run({ck,wait,until,reset,activate,read,type})
        if (results.length === before) throw Error('没有执行检查')
      } catch (e) {
        results.push('FAIL '+id+' '+String(e)+' '+e.stack)
      }
    }
  } catch(e) { results.push('FAIL '+String(e)+' '+e.stack) }
  clearInterval(progress)
  await fetch('/writing-result',{method:'POST',body:results.join('\n')})
}
