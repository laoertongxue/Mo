import { test } from 'node:test'
import { SourceRevision } from '../src/editor/source-revision.ts'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'
import { functionSource, sourceFile } from './sources.ts'

function setup() {
  const noop = () => {}
  const raw = 'a\r\n😀墨'
  const hit = { block: 0, u16_start: 5, u16_end: 6 }
  const panel = {
    input: { value: '墨' }, replaceInput: { value: '字' }, flags: () => ({}),
    visible: true, el: { style: {} }, open: noop, close() { this.visible = false },
    setCurrent: noop, rows: [] as unknown[], setResults(rows: unknown[]) { this.rows = rows },
  }
  const srcMode = {
    value: 'a\n😀墨', selectionStart: 0, selectionEnd: 0, selectionDirection: 'backward',
    focus: noop, setSelectionRange(a: number, b: number, dir = 'none') {
      this.selectionStart = a
      this.selectionEnd = b
      this.selectionDirection = dir
    },
  }
  const c: any = {
    askInApp: async () => true,
    SourceRevision, window: {addEventListener:noop}, docState: { curId: 'a' }, tabs: ['a','b'].map(id => ({ id, rev: 1 })),
    tid: () => c.docState.curId, cur: () => c.tabs.find(t => t.id === c.tid()),
    lazyPanel: () => ({ get: () => panel, current: panel }), edits: [],
    enqueueTabEdit: (_, job) => Promise.resolve().then(job),
    invoke: async (cmd, args) => {
      if (cmd === 'search_document') return [hit]
      if (cmd === 'get_document_text') return raw
      if (cmd === 'doc_meta') return { blocks: [{ u16_start: 0 }] }
      if (cmd === 'edit') c.edits.push(args)
      return raw
    },
    editorState: { viewMode: 'source', v: { scrollToBlock: noop, metaAt: noop, setBlocks: noop } },
    srcMode, srcModeOn: true, editingSource: () => true, editTail: new Map(),
    document: { activeElement: null, getElementById: noop }, proxy: { ime: {}, ta: { focus: noop } },
    revealSourceOffset: pos => srcMode.setSelectionRange(pos, pos),
    setSourceVisible: noop, syncSrcButtons: noop, syncWholeSelection: noop, clearSpan: noop, drawSpan: noop, selection: {spanSel:null},
    slashMenu: { hide: noop }, wikilinkMenu: { hide: noop }, scroller: {}, statusState: {},
    updateDocInfo: noop, paintFindMarks: noop, requestAnimationFrame: noop,
    activateBlock: noop, sourceOf: () => raw, applyEdit: noop, renderStats: noop,
    reportFailure: msg => assert.fail(msg),
  }
  const modules = ['source','search'].map(name => sourceFile('editor/' + name + '.ts')
    .replace(/^import [^]*? from '[^']+'$/gm, '').replace(/^export \{.*$/gm, '').replace(/^export /gm, ''))
  runInNewContext(stripTypeScriptTypes([
    ...['unitWidth','normalizeSource','normToRaw','rawToNorm'].map(n => functionSource('proxy', n)),
    ...modules, 'Object.assign(globalThis, { searchState, sourceState })',
  ].join('\n')), c)
  c.sourceState.srcRaw = raw
  return { c, panel, srcMode }
}

test('closing clears completed results and rows', async () => {
  const { c, panel } = setup()
  await c.openSearch()
  assert.equal(panel.rows.length, 1)
  c.closeSearchPanel()
  assert.equal(panel.rows.length, 0)
  assert.equal(c.searchState.searchBind, null)
})

test('查找跨屏时先绑定命中，滚动未结束退出也不能退回旧输入点', async () => {
  const {c} = setup()
  c.editorState.viewMode = 'wysiwyg'
  c.editorState.activeBlock = 9
  const order: string[] = []
  let done: () => void
  const pending = new Promise<void>(resolve => { done = resolve })
  c.editorState.v.nodeAt = () => ({})
  c.editorState.v.metaAt = () => ({ u16_start: 0, kind: 0 })
  c.editorState.v.whenSettled = async () => {}
  c.editorState.v.scrollToBlock = () => { order.push('scroll'); return pending }
  c.activateBlock = (block, _src, at, focus) => {
    c.editorState.activeBlock = block
    order.push('bind '+block+' '+at+' '+focus)
  }
  c.drawCaret = () => order.push('paint')
  c.proxy.ta.focus = () => order.push('focus')
  const opening = c.openSearch()
  await new Promise(resolve => setImmediate(resolve))
  c.closeSearchPanel()
  done!()
  await opening
  assert.deepEqual(order.slice(0, 2), ['bind 0 5 false','scroll'])
  assert.deepEqual(order.slice(-2), ['paint','focus'])
  assert.equal(c.editorState.activeBlock, 0)
  assert.equal(c.searchState.searchBind, null)
})

test('tab reset cannot carry rows or replace-all into another document', async () => {
  const { c, panel } = setup()
  await c.openSearch()
  c.docState.curId = 'b'
  Object.assign(c.searchState, { searchHits: [], searchBind: null, searchCur: -1 })
  await c.replaceAll()
  assert.equal(c.edits.length, 0)
  assert.equal(panel.rows.length, 0)
})

test('switch during full text read cancels replace-all', async () => {
  const { c } = setup()
  await c.openSearch()
  const invoke = c.invoke
  c.invoke = (cmd, args) => {
    if (cmd === 'get_document_text') c.docState.curId = 'b'
    return invoke(cmd, args)
  }
  await c.replaceAll()
  assert.equal(c.edits.length, 0)
})

test('queued replacement cannot consume another query result', async () => {
  const { c, panel } = setup()
  await c.openSearch()
  const pending = c.replaceCurrent()
  panel.input.value = 'a'
  await c.openSearch()
  await pending
  assert.equal(c.edits.length, 0)
  assert.equal(panel.rows.length, 1)
})

test('source and split select UTF-16 hit after CRLF and emoji', async () => {
  for (const mode of ['source', 'split']) {
    const { c, srcMode } = setup()
    c.editorState.viewMode = mode
    await c.openSearch()
    assert.deepEqual([srcMode.selectionStart, srcMode.selectionEnd], [4, 5])
  }
})

test('source to split and back preserves backward range', async () => {
  const { c, srcMode } = setup()
  srcMode.setSelectionRange(2, 5, 'backward')
  for (const mode of ['split', 'source']) {
    await c.setViewMode(mode)
    assert.deepEqual([srcMode.selectionStart, srcMode.selectionEnd, srcMode.selectionDirection], [2,5,'backward'])
  }
})

test('valid replace-all still submits one edit preserving CRLF', async () => {
  const { c } = setup()
  await c.openSearch()
  await c.replaceAll()
  assert.equal(c.edits.length, 1)
  assert.equal(c.edits[0].text, 'a\r\n😀字')
})

test('late split metadata cannot activate a block after returning to source', async () => {
  const { c } = setup()
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  const invoke = c.invoke
  c.invoke = (cmd, args) => {
    if (cmd !== 'doc_meta') return invoke(cmd, args)
    started.resolve(undefined)
    return waiting.promise
  }
  let activations = 0
  c.activateBlock = () => activations++
  const pending = c.setViewMode('split')
  await started.promise
  await c.setViewMode('source')
  waiting.resolve({ blocks: [{ u16_start: 0 }] })
  await pending
  assert.equal(activations, 0)
})

test('全部替换先预览，取消、条件变化和超过上限时不提交', async () => {
  const { c, panel } = setup()
  await c.openSearch()
  let asked = 0
  c.askInApp = async (message) => {
    asked++
    assert.match(message, /第 .+ 行/)
    return false
  }
  await c.replaceAll()
  assert.equal(asked, 1)
  c.askInApp = async () => { panel.replaceInput.value = '另一次'; return true }
  await c.replaceAll()
  const invoke = c.invoke
  c.invoke = async (cmd, args) => cmd === 'search_document' ? Array(2001).fill({u16_start:0,u16_end:1}) : invoke(cmd,args)
  await c.replaceAll()
  assert.equal(c.edits.length, 0)
})

test('长稿分栏解码期间发生编辑，丢弃旧结果并读取当前修订', async () => {
  const {c,srcMode}=setup()
  const first=Promise.withResolvers<string>()
  const pending=Promise.withResolvers<void>()
  let loads=0
  c.readSourceText=async()=>{
    if (++loads===1) {
      pending.resolve()
      return first.promise
    }
    return '新正文😀'
  }
  const p=c.setViewMode('split')
  await pending.promise
  assert.equal(srcMode.inert,true)
  c.cur().rev++
  first.resolve('旧正文')
  await p
  assert.equal(loads,2)
  assert.equal(srcMode.value,'新正文😀')
  assert.equal(srcMode.inert,false)
})
