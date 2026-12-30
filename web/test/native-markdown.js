import { openDoc } from '/src/documents/open.ts'
import { closeTab } from '/src/documents/tabs.ts'
import { invoke } from '@tauri-apps/api/core'
import { welcomeState } from '/src/app/welcome.ts'
import { cur, tid } from '/src/documents/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { srcMode } from '/src/app/dom.ts'
import { editorState as e, selection } from '/src/editor/session.ts'
import { setViewMode as view } from '/src/editor/source.ts'
import { activateBlock } from '/src/editor/activation.ts'
import { applyDocumentText } from '/src/documents/history.ts'
import { saveTab } from '/src/documents/save.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { runInline } from '/src/editor/formatting.ts'
import { selectAll } from '/src/editor/select-all.ts'
import { groupPrintHeadings, preparePrintStage } from '/src/export/document.ts'
import { cases } from './markdown-fixtures.mjs'
import { configState } from '/src/settings/preferences.ts'
import { applyAutosave } from '/src/documents/drafts.ts'

const wait = (n) => new Promise((r) => setTimeout(r, n))
const tests = []
const ck = (label, ok, info = '') => tests.push({ label, ok: !!ok, ...(!ok ? { info } : {}) })
const read = () => invoke('get_document_text', { tab: tid() })
const norm = (s) => s.replace(/\r\n?/g, '\n')
async function activate(i, pos) {
  await e.v.scrollToBlock(i)
  await activateBlock(i, await invoke('get_block_source', { tab: tid(), index: i }), pos)
  await wait(30)
}
async function rendered() {
  let prep = await preparePrintStage()
  try {
    const q = (s) => prep.stage.querySelector(s)
    for (const [name, selector] of Object.entries({
      quote: 'blockquote blockquote ol ul',
      checks: 'ol ol ul li input[type=checkbox]',
      nested: 'strong em',
      boldlink: 'strong a',
      table: 'table th',
      quoteTable: 'blockquote table td',
      fenced: 'pre code.language-markdown',
      nestedCode: 'li pre code',
      math: '.katex',
      diagram: '.md-mermaid svg',
      details: 'details summary',
      reference: 'a[title="参考标题"]',
      highlight: 'mark',
      wiki: '.md-wikilink',
    }))
      ck('render ' + name, q(selector))
    ck(
      'fence literal',
      q('pre code.language-markdown')?.textContent.includes('**代码内** ==高亮== [[链接]] $x$'),
    )
    ck('code isolation', !q('pre code mark,code .md-wikilink,code .katex'))
    ck('escaped pipe', q('tbody td')?.textContent === 'A|B', q('tbody td')?.textContent)
    ck('footnote reference', q('[data-footnote-ref],sup.footnote-ref'))
    ck('front matter', q('.md-fm'))
    ck('HTML structure', q('details summary')?.textContent === '说明')
    ck('list literal', q('li pre code')?.textContent.includes('列表中'))
    ck('no inline bleed', !q('pre strong, pre .md-wikilink, code mark'))
  } finally {
    prep.cleanup()
  }
}
async function edit() {
  const t = cur(),
    ta = proxy.ta
  const reset = async (text) => {
    await view('wysiwyg')
    await applyDocumentText(t, text)
    await e.v.whenSettled()
    await activate(0, 0)
  }
  const fileTitle = t.path.split('/').pop().replace(/\.md$/i, '')
  for (const title of [fileTitle, '另一标题']) {
    await reset('# ' + title + '\n\n正文')
    const prep = await preparePrintStage()
    try {
      ck('heading remains ' + title, prep.stage.querySelector('h1')?.textContent === title)
      groupPrintHeadings(prep.stage)
      const group = prep.stage.querySelector('.print-heading-group')
      ck('short lead stays with heading ' + title,
        group?.querySelector('h1')?.textContent === title && group.querySelector('p')?.textContent === '正文')
      const header = prep.stage.querySelector('.pdf-head')
      ck('file header ' + title, title === fileTitle ? !header : header?.textContent === fileTitle)
    } finally {
      prep.cleanup()
    }
  }
  for (const [lead, expected] of [['- 南桥\n- 渡口', true], ['> 一叶扁舟', true], ['- 长列表\n'.repeat(24), false]]) {
    await reset('## 渡口\n\n' + lead)
    const prep = await preparePrintStage()
    try {
      groupPrintHeadings(prep.stage)
      ck('print heading with ' + lead.slice(0, 4), !!prep.stage.querySelector('.print-heading-group') === expected)
    } finally {
      prep.cleanup()
    }
  }
  for (const [name, src] of Object.entries(cases)) {
    const orig = src + '\n\n尾段哨兵。'
    await reset(orig)
    const idx = orig.indexOf('尾段')
    await view('source')
    srcMode.setRangeText('改写', idx, idx + 2, 'end')
    srcMode.dispatchEvent(new InputEvent('input', { data: '改写', inputType: 'insertText', bubbles: true }))
    await view('split')
    await view('wysiwyg')
    ck(name + ' edit', (await read()) === orig.replace('尾段', '改写'))
    await doUndo()
    ck(name + ' undo', (await read()) === orig)
    await doRedo()
    ck(name + ' redo', (await read()) === orig.replace('尾段', '改写'))
  }
  for (const [name, needle] of Object.entries({
    meta: '起始',
    inline: '斜体',
    quote: '深层列表',
    list: '任务',
    table: '汉字',
    nestedTable: '乙',
    code: '代码内',
    inlineCode: 'literal',
    fence: '列表中',
    math: 'mc',
    diagram: '清晨',
    html: '内容',
    refs: '第二行',
    space: '下一行',
  })) {
    const block = cases[name],
      raw = block + '\n\n末段保留。'
    const idx = raw.indexOf(needle)
    const marker = name === 'math' ? 'xy' : '新词'
    const expected = raw.slice(0, idx) + marker + raw.slice(idx + needle.length)
    for (const side of ['wysiwyg', 'source', 'split']) {
      await reset(raw)
      if (side !== 'wysiwyg') await view(side)
      let el = srcMode
      if (side === 'wysiwyg') {
        let i = 0
        while (i + 1 < e.v.metaCount() && e.v.metaAt(i + 1).u16_start <= idx) i++
        const local = idx - e.v.metaAt(i).u16_start
        await activate(i, local)
        el = ta
        if (!el.value.includes(needle)) {
          ck(name + ' local mapping', false, el.value)
          continue
        }
        el.setSelectionRange(local, local + needle.length, 'backward')
      } else {
        el.focus()
        el.setSelectionRange(idx, idx + needle.length, 'backward')
      }
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      el.setRangeText(marker, el.selectionStart, el.selectionEnd, 'end')
      el.dispatchEvent(new CompositionEvent('compositionend', { data: marker, bubbles: true }))
      await e.lastEdit
      const label = name + ' inside ' + side
      ck(label, (await read()) === expected, await read())
      await view('source')
      ck(label + ' mirror', srcMode.value === expected, srcMode.value)
      await view('wysiwyg')
      await doUndo()
      ck(label + ' undo', (await read()) === raw, await read())
      await doRedo()
      ck(label + ' redo', (await read()) === expected, await read())
    }
  }
  for (const [raw, pos, shift, expected] of [
    ['> > 09) [X]  甲乙', '甲', false, '> > 09) [X]  甲\n> > 10) [ ]  乙'],
    ['> - 父\n>   - 子\n> - 后', '父', false, '> - 父\n>   - 子\n> - \n> - 后'],
    ['> 12) [X] 内容', '容', true, '> 12) [X] 内容\\\n>     '],
    ['> ~~~\n> - 示例\n> ~~~', '例', false, '> ~~~\n> - 示例\n> \n> ~~~'],
    ['> > 甲乙', '甲', false, '> > 甲\n> > 乙'],
  ]) {
    await reset(raw)
    await activate(0, raw.indexOf(pos) + 1)
    const { handleEnter } = await import('/src/editor/keyboard.ts')
    const handled = handleEnter(shift)
    await e.lastEdit
    ck('Enter ' + raw, handled && (await read()) === expected, await read())
    await doUndo()
    ck('Enter undo ' + pos, (await read()) === raw)
  }
  for (const [body, cmd] of [
    ['[链接](https://a/b(c))', 'bold'],
    ['`a[b]`', 'bold'],
    ['[链接](https://a/b(c))', 'italic'],
    ['`a[b]`', 'strike'],
    ['[[笔记]]', 'bold'],
    ['a`b', 'inline-code'],
    ['`甲` 和 `乙`', 'inline-code'],
  ]) {
    for (const side of ['wysiwyg', 'source']) {
      const raw = '前' + body + '后'
      await reset(raw)
      if (side === 'source') await view('source')
      const el = side === 'source' ? srcMode : ta
      el.focus()
      el.setSelectionRange(1, raw.length - 1, 'backward')
      await runInline(cmd)
      await e.lastEdit
      const changed = await read()
      ck('format ' + side + body, changed !== raw && changed.includes(body), changed)
      await view('split')
      await view('source')
      ck('format mirror ' + side + body, srcMode.value === changed)
      await doUndo()
      ck('format undo ' + side + body, (await read()) === raw)
      await doRedo()
      ck('format redo ' + side + body, (await read()) === changed)
    }
  }
  await reset('开始 **春江潮水** 末尾。\n\n第二段。')
  await activate(0, 5)
  ta.setSelectionRange(5, 9, 'backward')
  await wait(60)
  await view('source')
  ck(
    'body->source selection',
    srcMode.selectionStart === 5 && srcMode.selectionEnd === 9 && srcMode.selectionDirection === 'backward',
    [srcMode.selectionStart, srcMode.selectionEnd, srcMode.selectionDirection],
  )
  srcMode.setSelectionRange(5, 9, 'backward')
  await view('wysiwyg')
  await wait(80)
  ck(
    'source->body selection',
    ta.selectionStart === 5 && ta.selectionEnd === 9 && ta.selectionDirection === 'backward',
    [ta.selectionStart, ta.selectionEnd, ta.selectionDirection],
  )
  await reset('甲段首\r\n\r\n乙段中\r\n\r\n丙段末')
  await view('source')
  srcMode.setSelectionRange(1, 12, 'backward')
  await view('wysiwyg')
  await wait(60)
  ck('cross selection', selection.spanSel?.aBlock === 2 && selection.spanSel?.fBlock === 0, selection.spanSel)
  await view('source')
  ck(
    'cross return',
    srcMode.selectionStart === 1 && srcMode.selectionEnd === 12 && srcMode.selectionDirection === 'backward',
    [srcMode.selectionStart, srcMode.selectionEnd],
  )
  await reset('首段\n\n末段')
  await selectAll()
  await view('source')
  ck('whole selection', srcMode.selectionStart === 0 && srcMode.selectionEnd === 6, [
    srcMode.selectionStart,
    srcMode.selectionEnd,
  ])
  await view('wysiwyg')
  await wait(100)
  await reset('第一段\n\n**第二段**\n\n尾段')
  await Promise.all([view('source'), view('split'), view('wysiwyg')])
  ck('fast last request', e.viewMode === 'wysiwyg', e.viewMode)
}
export async function run() {
  const { files } = await (await fetch('/qa-data')).json()
  const result = { tests }
  try {
    while (!welcomeState.shellReady || !cur()?.path) await wait(100)
    if (cur().path !== files[0].doc) throw Error('wrong starting path')
    await verify('edit', files[0])
    for (const file of files.slice(1)) {
      await invoke('debug_grant_path', { path: file.doc })
      await openDoc(file.doc, true)
      await verify('round', file)
      if (cur().dirty || !await closeTab(cur().id)) throw Error(file.id + ' 关闭失败')
      await openDoc(file.doc, true)
      await verify('reopen', file)
      if (cur().dirty || !await closeTab(cur().id)) throw Error(file.id + ' 重开后关闭失败')
    }
  } catch (e) {
    result.error = String(e) + ' ' + e.stack
  }
  await fetch('/qa-done', { method: 'POST', body: JSON.stringify(result) })
}

async function verify(mode, { doc, expected }) {
  if (cur().path !== doc) throw Error('wrong path')
  await e.v.whenSettled()
  await wait(180)
  ck('boot', (await read()) === expected)
  if (mode === 'edit') {
    configState.settings.autosave_secs = 0
    applyAutosave()
    await rendered()
    await edit()
    await view('wysiwyg')
    await applyDocumentText(cur(), expected)
    await e.v.whenSettled()
    ck('restore original after edit tests', (await read()) === expected)
    ck('final save', await saveTab(cur(), false))
  } else if (mode === 'round') {
    for (let cycle = 0; cycle < 6; cycle++) {
      for (const dest of cycle % 2 ? ['split', 'source', 'wysiwyg'] : ['source', 'split', 'wysiwyg']) {
        await view(dest)
        ck(
          cycle + dest,
          e.viewMode === dest &&
            (await read()) === expected &&
            (dest === 'wysiwyg' || srcMode.value === norm(expected)) &&
            !cur().dirty,
        )
      }
    }
    ck('save', await saveTab(cur(), false))
  } else if (mode === 'reopen') {
    await view('source')
    ck('source reread', srcMode.value === norm(expected))
    await view('wysiwyg')
    ck('return reread', (await read()) === expected)
  }
}
