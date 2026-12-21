import { dialogIds } from '../ui/modal'

export function group(labelText: string): HTMLElement {
  const g = document.createElement('section')
  g.className = 'settings-group'
  const l = document.createElement('h3')
  l.className = 'settings-group-label'
  l.textContent = labelText
  g.appendChild(l)
  return g
}

export function hintEl(text: string): HTMLElement {
  const s = document.createElement('span')
  s.className = 'hint'
  s.textContent = text
  return s
}

export function rowEl(labelText: string, hint: HTMLElement | null, control: HTMLElement): HTMLElement {
  const row = document.createElement('div')
  row.className = 'settings-row'
  const label = document.createElement('span')
  const text = document.createElement('span')
  text.id = `settings-row-label-${++dialogIds.dialogSeq}`
  text.textContent = labelText
  label.appendChild(text)
  if (hint) label.appendChild(hint)
  // 标签文本在 span 里，不关联的话读屏念不出这一项是什么；按钮自带文字就不覆盖。
  const bind = (c: HTMLElement): void => {
    if (c.matches('select, input, textarea') && !c.hasAttribute('aria-label') && !c.hasAttribute('aria-labelledby')) {
      c.setAttribute('aria-labelledby', text.id)
    }
  }
  if (control.matches('select, input, textarea')) bind(control)
  else control.querySelectorAll<HTMLElement>('select, input, textarea').forEach(bind)
  row.appendChild(label)
  row.appendChild(control)
  return row
}

export function switchEl(label: string, get: () => boolean, set: (v: boolean) => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'switch'
  b.setAttribute('role', 'switch')
  b.setAttribute('aria-label', label)
  b.onclick = () => {
    if (b.disabled) return
    const next = !get()
    set(next)
    paintSwitch(b, get())
  }
  return b
}

export function paintSwitch(b: HTMLButtonElement, on: boolean): void {
  b.classList.toggle('on', on)
  b.setAttribute('aria-checked', on ? 'true' : 'false')
}

/** 旧版/非预设值（1.7、段距 20/36、自定义版心）不能假装成预设：临时插入并选中「当前 X」选项。 */
export const syncReadingSelect = (sel: HTMLSelectElement, value: string, label: string): void => {
  sel.querySelectorAll('option[data-current-value]').forEach((o) => o.remove())
  if (![...sel.options].some((o) => o.value === value)) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    o.dataset.currentValue = '1'
    sel.appendChild(o)
  }
  sel.value = value
}

export function connectionField(
  labelText: string,
  placeholder: string,
  onInput: () => void,
  type: 'text' | 'password' = 'text',
) {
  const wrap = document.createElement('div')
  wrap.className = 'settings-field'
  const label = document.createElement('label')
  const caption = document.createElement('span')
  caption.textContent = labelText
  const input = document.createElement('input')
  input.type = type
  input.className = 'settings-input settings-input-wide'
  input.placeholder = placeholder
  input.spellcheck = false
  input.autocomplete = 'off'
  label.append(caption, input)
  wrap.appendChild(label)
  input.addEventListener('input', onInput)
  return { el: wrap, input }
}
