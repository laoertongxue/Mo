import { openModal } from './modal'

/** 菜单建表先预览行列。斜杠命令仍能立即进入第一格。 */
export function chooseTableSize(): Promise<string | null> {
  return new Promise(resolve => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('form')
    box.className = 'modal-box table-size'
    box.setAttribute('aria-label','插入表格')
    const title = document.createElement('h2')
    title.textContent = '插入表格'
    const fields = document.createElement('div')
    const field = (name: string, max: number) => {
      const label = document.createElement('label')
      label.textContent = name
      const input = document.createElement('input')
      input.type = 'number'
      input.setAttribute('aria-label', name)
      input.min = '1'
      input.max = String(max)
      input.value = '3'
      input.required = true
      label.append(input)
      fields.append(label)
      return input
    }
    const rows = field('数据行', 100)
    const cols = field('列数', 30)
    const sample = document.createElement('div')
    sample.className = 'table-size-preview'
    sample.setAttribute('aria-hidden', 'true')
    const summary = document.createElement('p')
    summary.setAttribute('aria-live','polite')
    const buttons = document.createElement('div')
    buttons.className = 'modal-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    const insert = document.createElement('button')
    insert.type = 'submit'
    insert.className = 'confirm-action'
    insert.textContent = '插入'
    buttons.append(cancel,insert)
    box.append(title,fields,sample,summary,buttons)
    back.append(box)
    const finish = (value:string|null) => {
      back.remove()
      dispose()
      resolve(value)
    }
    const draw = () => {
      sample.replaceChildren()
      insert.disabled = !box.checkValidity()
      if (insert.disabled) {
        summary.textContent = '请输入 1–100 行、1–30 列的整数'
        return
      }
      const r = rows.valueAsNumber, c = cols.valueAsNumber
      sample.style.gridTemplateColumns = 'repeat(' + Math.min(12,c) + ',1fr)'
      for (let y=0;y<=Math.min(r,6);y++)
        for(let x=0;x<Math.min(c,12);x++) sample.append(document.createElement(y ? 'span' : 'b'))
      summary.textContent = '另含 1 行表头，共 ' + (r + 1) + ' 行 × ' + c + ' 列' +
        (r > 6 || c > 12 ? '（仅预览左上角）' : '')
    }
    fields.oninput = draw
    cancel.onclick = () => finish(null)
    back.onclick = e => { if (e.target === back) finish(null) }
    box.onsubmit = event => {
      event.preventDefault()
      if (!box.checkValidity()) return
      const line = '|' + '  |'.repeat(cols.valueAsNumber)
      finish([line, '|' + ' --- |'.repeat(cols.valueAsNumber), ...Array(rows.valueAsNumber).fill(line)].join('\n'))
    }
    document.body.append(back)
    draw()
    const dispose = openModal(box, () => finish(null), rows)
    rows.select()
  })
}
