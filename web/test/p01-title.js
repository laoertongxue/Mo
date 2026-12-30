import { invoke } from '@tauri-apps/api/core'
import { documentAlert, clearDocumentAlert } from '/src/app/status.ts'
import { cur, tabs } from '/src/documents/session.ts'
import { newDoc } from '/src/documents/open.ts'
import { closeTab, gotoTab } from '/src/documents/tabs.ts'
import { saveTab } from '/src/documents/save.ts'
import { writeDraft } from '/src/documents/drafts.ts'
import { queueDraft } from '/src/documents/lifecycle.ts'
import { draftKeyFor } from '/src/draft-key.ts'
import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { slashMenu } from '/src/editor/completion.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const original = cur()
  const before = await read()
  const focus = document.activeElement
  const scroll = document.getElementById('scroller')
  const top = scroll.scrollTop
  const range = [proxy.ta.selectionStart, proxy.ta.selectionEnd, proxy.ta.selectionDirection]
  const key = (el, key, options = {}) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
  const current = s => document.querySelector('#tabs .tab.cur ' + s)
  const title = () => until('#tabs .tab.cur .tab-title-input')
  const saved = () => document.getElementById('status-saved').textContent
  const hint = () => getComputedStyle(document.getElementById('content'), '::before').content.includes('/')
  const enterName = (field, name) => {
    field.value = name
    field.dispatchEvent(new InputEvent('input', { bubbles: true, data: name, inputType: 'insertText' }))
  }
  let draft
  try {
    if (original.path) {
      const old = original.path
      current('.tab-rename').click()
      const field = await title()
      ck(field.value === old.split(/[\\/]/).pop(), 'P1-03 existing file edits its file name')
      enterName(field, '放弃这次改名')
      key(field, 'Escape')
      await wait(30)
      ck(original.path === old && await read() === before && !current('.tab-title-input'),
        'P1-03 Escape leaves existing path and exact Markdown intact')
    }
    const conflict = async () => {
      const reply = await fetch('/writing-disk-conflict',{ method:'POST', headers:{'x-mo-test':'conflict'} })
      if (!reply.ok) throw Error('临时冲突测试不可用')
    }
    await reset('文稿待保存')
    await writeDraft(original)
    await conflict()
    try {
      const attempt = saveTab(original, false)
      ck(saved() === '保存中…', 'P1-07 保存期间状态')
      ck(!await attempt && original.dirty && saved() === '保存失败 · 草稿已保护' &&
        await read() === '文稿待保存', 'P1-07 真实磁盘冲突保留输入和保护状态', saved())
    } finally { await conflict() }
    const retry = await until('#document-save-' + original.id + ' button')
    retry.click()
    for (let i=0;i<80 && (original.dirty || original.saving);i++) await wait(25)
    ck(!original.dirty && saved().startsWith('已保存') &&
      !document.getElementById('document-save-'+original.id), 'P1-07 真实重试成功并清掉失败提示', saved())
    await reset(before)
    await newDoc()
    draft = cur()
    const body = () => invoke('get_document_text', { tab: draft.id })
    await wait(60)
    ck(!draft.path && document.activeElement === proxy.ta && hint() && await body() === '',
      'P1-03 empty page accepts typing immediately and shows slash hint')
    ck(saved() === '未保存为文件', 'P1-07 blank page never claims a file was saved', saved())
    current('.tab-main').click()
    const field = await title()
    ck(document.activeElement === field && field.placeholder === '未命名', 'P1-03 click untitled to name')
    key(field, 'Enter')
    ck(document.activeElement === proxy.ta && !draft.draftTitle && !draft.dirty, 'P1-03 empty title can be skipped')
    current('.tab-rename').click()
    const named = await title()
    enterName(named, '中文草稿')
    key(named, 'Enter', { isComposing: true })
    ck(document.activeElement === named, 'P1-03 IME Enter leaves title editing active')
    key(named, 'Enter')
    await wait(30)
    ck(document.activeElement === proxy.ta && current('.tab-name').textContent === '中文草稿' &&
      document.title.includes('中文草稿') && !draft.path && await body() === '' && hint(),
      'P1-03 Enter returns to body without adding an H1 or opening a file')
    type('/')
    await editorState.lastEdit
    await wait(60)
    ck(slashMenu.open && !hint() && await body() === '/', 'P1-03 slash replaces hint and opens menu')
    key(proxy.ta, 'Escape')
    type('正文')
    await editorState.lastEdit
    const text = await body()
    ck(text === '/正文', 'P1-03 title is absent from the typed Markdown', text)
    const main = current('.tab-main')
    main.focus()
    key(main, 'F2')
    const edit = await title()
    enterName(edit, '临时标题')
    key(edit, 'Escape')
    await wait(30)
    ck(current('.tab-name').textContent === '中文草稿' && document.activeElement === proxy.ta &&
      await body() === text, 'P1-03 F2 and Escape preserve name and typed text')
    await writeDraft(draft)
    const copy = await invoke('read_draft', { key: draftKeyFor(draft) })
    ck(copy?.text === text && copy.title === '中文草稿' && copy.path === '' && saved() === '草稿已保护 · 未保存为文件',
      'P1-07 real pathless draft matches Markdown and does not count as a saved file', saved())
    documentAlert(draft, 'save', '测试保存失败', async () => clearDocumentAlert(draft, 'save'))
    ck(saved() === '保存失败 · 草稿已保护', 'P1-07 save error keeps protected draft visible', saved())
    document.querySelector('#document-save-' + draft.id + ' button').click()
    await wait(20)
    ck(saved() === '草稿已保护 · 未保存为文件', 'P1-07 retry clears test error without granting a path', saved())
    await gotoTab(original.id)
    ck(await read() === before && !saved().includes('保存失败'), 'P1-07 status follows active document')
    await gotoTab(draft.id)
    ck(current('.tab-name').textContent === '中文草稿' && await body() === text, 'P1-03 name survives tab switch')
  } finally {
    if (draft && draft !== original && tabs.includes(draft)) {
      slashMenu.hide()
      clearDocumentAlert(draft, 'save')
      if (cur() !== draft) await gotoTab(draft.id)
      const closing = closeTab(draft.id)
      if (draft.dirty) {
        const actions = await until('.modal-back .modal-actions')
        Array.from(actions.querySelectorAll('button')).find(b => b.textContent === '移入回收站').click()
      }
      const closed = await closing
      const draftKey = draftKeyFor(draft)
      const retired = await queueDraft(draftKey, () => invoke('read_draft', { key: draftKey }))
      ck(closed && !retired, 'P1-03 temporary draft moved out of active drafts')
    }
    if (cur() !== original) await gotoTab(original.id)
    scroll.scrollTop = top
    proxy.ta.setSelectionRange(...range)
    if (focus?.isConnected) focus.focus({ preventScroll: true })
    ck(await read() === before, 'P1-03 original Markdown unchanged after cleanup')
  }
}
