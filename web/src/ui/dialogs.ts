import { dialogIds, openModal } from './modal'

export function askText(message: string, value: string, okLabel: string): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    const text = document.createElement('p')
    text.id = `ask-dialog-text-${++dialogIds.dialogSeq}`
    text.textContent = message
    box.setAttribute('aria-labelledby', text.id)
    const input = document.createElement('input')
    input.type = 'text'
    input.setAttribute('aria-labelledby', text.id)
    input.value = value
    input.style.width = '100%'
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    let done = false
    let dispose: (() => void) | null = null
    const finish = (v: string | null) => {
      if (done) return
      done = true
      const d = dispose
      dispose = null
      back.remove()
      d?.()
      resolve(v)
    }
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    cancel.onclick = () => finish(null)
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.textContent = okLabel
    ok.onclick = () => finish(input.value)
    ok.className = 'confirm-action'
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      e.stopPropagation()
      finish(input.value)
    })
    actions.append(cancel, ok)
    box.append(text, input, actions)
    back.appendChild(box)
    document.body.appendChild(back)
    dispose = openModal(box, () => finish(null), input)
    input.select()
  })
}

export function askInApp(message: string, okLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    const text = document.createElement('p')
    text.id = `ask-dialog-text-${++dialogIds.dialogSeq}`
    text.textContent = message
    box.setAttribute('aria-labelledby', text.id)
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    let done = false
    let dispose: (() => void) | null = null
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      const d = dispose
      dispose = null
      back.remove()
      d?.()
      resolve(ok)
    }
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    cancel.onclick = () => finish(false)
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.textContent = okLabel
    ok.onclick = () => finish(true)
    ok.className = 'confirm-action'
    actions.append(cancel, ok)
    box.append(text, actions)
    back.appendChild(box)
    back.addEventListener('click', (e) => {
      if (e.target === back) finish(false)
    })
    document.body.appendChild(back)
    // 破坏性确认默认聚焦「取消」。
    dispose = openModal(box, () => finish(false), cancel)
  })
}
