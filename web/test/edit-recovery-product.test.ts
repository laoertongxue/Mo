import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'
import katex from 'katex'
import { functionSource } from './sources.ts'

function load(ctx: any, file: string, ...names: string[]) {
  runInNewContext(stripTypeScriptTypes(names.map(name => functionSource(file, name)).join('\n')), ctx)
}
const noop = () => {}
function library() {
  const c: any = {
    configState: { settings: { notes_root: 'A' } },
    completion: { wikiGen: 0, menuGen: 0, wikiRoot: '', wikiNotesCache: [], wikiNotesAt: 0 },
    wikilinkMenu: { hide: noop }, notes: [], opened: [], renderStats: noop,
    invoke: async () => ({ notes: c.notes }),
    openDoc: async (path: string) => c.opened.push(path),
    reportFailure: (msg: string, action: any) => { c.msg = msg; c.action = action },
  }
  load(c, 'editor/completion', 'invalidateWikiNotes', 'ensureWikiNotes')
  load(c, 'editor/media', 'openWikilink')
  return c
}
test('失效双链不能打开相似标题，更新笔记后可以重试', async () => {
  const c = library()
  c.notes = [{ title: '计划副本', path: 'A/copy.md' }]
  await c.openWikilink('计划')
  assert.deepEqual(c.opened, [])
  assert.match(c.msg, /未找到/)
  c.notes = [{ title: '计划', path: 'A/new.md' }]
  await c.action.run()
  assert.deepEqual(c.opened, ['A/new.md'])
})
test('同名双链不猜测目标', async () => {
  const c = library()
  c.notes = ['1','2'].map(path => ({ title: '计划', path }))
  await c.openWikilink('计划')
  assert.deepEqual(c.opened, [])
  assert.match(c.msg, /同名/)
})
test('按文件名打开失败有反馈，重试不跨笔记库', async () => {
  const c = library()
  c.notes = [{ title: '计划', path: 'A/PLAN.md' }]
  c.openDoc = async () => { throw Error('missing') }
  await c.openWikilink('plan')
  assert.match(c.msg, /打开/)
  c.configState.settings.notes_root = 'B'
  c.openDoc = async () => c.opened.push('wrong')
  await c.action.run()
  assert.deepEqual(c.opened, [])
})
test('扫描失败与没有匹配笔记分别提示', async () => {
  const c = library()
  c.invoke = async () => { throw Error('offline') }
  await c.openWikilink('计划')
  assert.match(c.msg, /读取|扫描/)
})
for (const whole of [true, false]) {
  test('双链补全保护已修改的文字，并复用已有右括号 whole=' + whole, async () => {
    const c = library()
    Object.assign(c, {
      editorState: { activeRaw: '正文内容', activeBlock: 0, wholeDoc: whole },
      docState: { curId: 'a' }, tid: () => 'a', readOnly: false,
      blockMeta: () => ({ u16_start: 0 }), normalizeSource: String, normToRaw: (_: string, n: number) => n,
      enqueueTabEdit: (_: string, job: any) => job(), applyEdit: noop, syncSourceView: noop,
      invoke: async (cmd: string, args: any) => cmd === 'edit' ? c.edit = args : c.editorState.activeRaw,
    })
    load(c, 'wikilink-menu', 'detectWikilink', 'wikiInsertText')
    load(c, 'editor/completion', 'applyWikilink')
    const apply = () => c.applyWikilink({ title: '计划' }, { start: 0, query: '计' })
    await apply()
    assert.equal(c.edit, undefined)
    c.editorState.activeRaw = '[[计]]正文'
    await apply()
    assert.equal(c.edit.text + c.editorState.activeRaw.slice(c.edit.end), '[[计划]]正文')
  })
}
test('伪闭合行仍是代码，合法的加长围栏允许插图', async () => {
  const c: any = {
    tid: () => 'a', editingSource: () => false, srcModeOn: false, srcMode: {}, KIND: { CODE: 1 },
    editorState: { activeBlock: 0, v: { metaAt: (i: number) => i === 0 ? { kind: 1, u16_start: 0 } : null } },
    writingEdit: async (plan: any) => { c.edit = plan(c.raw); return false },
    renderStats: (s: string) => { c.msg = s },
  }
  load(c, 'editor/block-source', 'eolOf')
  load(c, 'editor/writing-actions', 'insertDiagram')
  for (const fence of ['~~~', '```']) {
    c.raw = fence + 'js\r\nx\r\n' + fence + 'text'
    await c.insertDiagram('图')
    assert.equal(c.edit, null)
    assert.match(c.msg, /闭合/)
    c.raw = fence + 'js\r\nx\r\n' + fence + fence
    await c.insertDiagram('图')
    assert.equal(c.edit.text, '\r\n\r\n图\r\n\r\n\u200b')
    assert.equal(c.edit.placeholder, true)
    c.srcModeOn = true
    await c.insertDiagram('图')
    assert.equal(c.edit.text, '\r\n\r\n图\r\n\r\n')
    c.srcModeOn = false
  }
})
test('公式编辑保留 CRLF，失焦时不能覆盖已变更的块', () => {
  let blur: any
  const area: any = { setAttribute: noop, addEventListener: (_: string, cb: any) => { blur = cb } }
  const raw = '$$\r\nx\r\n$$'
  const c: any = {
    document: { querySelectorAll: () => [], createElement: () => area },
    srcModeOn: false, tid: () => 'a',
    editorState: { activeRaw: raw, activeBlock: 0, v: { nodeAt: () => ({ appendChild: noop }), remeasure: noop } },
    mutateBlock: async (_: number, map: any) => { c.map = map },
  }
  load(c, 'editor/block-source', 'eolOf')
  load(c, 'editor/math', 'showMathBar')
  c.showMathBar()
  area.value = '$$\ny\n$$'
  blur()
  assert.equal(c.map(raw), raw.replace('x', 'y'))
  assert.equal(c.map('正文'), '正文')
})
test('KaTeX 语法错误有中文提示，修正后清除', () => {
  const c: any = {
    katex, formulaHtml: new Map(), DONE: 'data-md-enhanced',
    document: { createElement: () => ({ setAttribute: noop, querySelector: () => null }) },
  }
  load(c, 'render-math', 'build')
  const bad = c.build('\\frac{1', false, null)
  assert.match(bad.innerHTML, /katex-error/)
  assert.match(bad.title, /公式/)
  assert.ok(!c.build('x', false, null).title)
})

test('图表解析器返回对象时，保留源码及前导空行对应的错误行', () => {
  const c: any = {
    DONE: 'data-md-enhanced',
    document: { createElement: () => ({
      dataset: {}, children: [] as any[], setAttribute: noop,
      appendChild(child: any) { this.children.push(child) },
    }) },
  }
  load(c, 'render-diagram', 'degrade')
  const src = '\r\nflowchart TD\r\nA-->[\r\n'
  c.degrade({ getAttribute: () => null, replaceWith: (box: any) => { c.box = box } },
    src, { message: 'Parse error on line 2: unexpected token' })
  assert.equal(c.box.dataset.errorLine, '3')
  assert.match(c.box.children[0].textContent, /第 3 行/)
  assert.equal(c.box.children[1].children[0].textContent, src)
})
