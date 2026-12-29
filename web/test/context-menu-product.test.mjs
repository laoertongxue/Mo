import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { BLOCK_COMMANDS } from '../src/paragraph.ts'
import { INLINE_ITEMS } from '../src/editor/commands.ts'
import { selectionBlocks } from '../src/editor/selection-block.ts'
import { shortcutLabel } from '../src/shortcuts.ts'
import { imageWidthChange } from '../src/editor/markdown-compatibility.ts'

// Load only the UI under test. No app startup, storage, Tauri or real clipboard.
function load(file, env, deps = {}) {
  const source = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8')
  const outputText = stripTypeScriptTypes(source)
    .replace(/^import [^']*'[^']+';?/gm, '')
    .replace(/^export /gm, '')
  const names = { 'ui/context-menu': 'createContextMenu', 'editor/context-menu': 'ctxMenu, showEditorContextMenu', 'writing-ui': 'selectionBar' }
  return Function(...Object.keys(env), ...Object.keys(deps), outputText + '\nreturn {' + names[file] + '}')(
    ...Object.values(env), ...Object.values(deps))

}

function fixture(selected = false, overrides = {}) {
  const calls = []
  class Element {
    children = []
    dataset = {}
    style = {}
    events = {}
    isConnected = true
    offsetWidth = 200
    get offsetHeight() { return this.children.length * 30 }
    set textContent(value) { this.children = []; this.text = value }
    setAttribute(k, v) { this[k] = v }
    addEventListener(k, fn) { this.events[k] = fn }
    append(...nodes) { this.children.push(...nodes) }
    appendChild(node) { this.append(node) }
    querySelectorAll() { return this.children.filter(c => c.role === 'menuitem') }
    querySelector() { return this.querySelectorAll()[0] }
    focus() { document.activeElement = this }
    click() { this.onclick() }
    scrollIntoView() {}
  }
  const proxy = new Element()
  const document = Object.assign(new Element(), { createElement: () => new Element(), body: new Element(), activeElement: proxy })
  const window = Object.assign(new Element(), { innerWidth: 640, innerHeight: 450 })
  const env = { document, window, HTMLElement: Element, HTMLTableRowElement: Element }
  const deps = {
    ...load('ui/context-menu', env), readOnly: false, lazyPanel: create => { const panel = create(); return { get: () => panel } }, BLOCK_COMMANDS, INLINE_ITEMS, shortcutLabel,
    hasEditorSelection: () => selected, runBlockCommand: cmd => calls.push(cmd),
    runInline: cmd => calls.push(cmd), copyRendered: () => calls.push('copy'),
    tid: () => 1, imageOccurrence: () => 0, editorState: { activeBlock: 0, activeRaw: 'synthetic' },
    tableState: {}, isTable: () => true, isHtmlTable: () => false,
    mutateBlock: (index, apply, _caret, tab, target) => calls.push([index, apply(deps.editorState.activeRaw), tab, target]),
    tableMerge: (...args) => args, imageWidthChange,
    ...overrides,
  }
  const { ctxMenu, showEditorContextMenu } = load('editor/context-menu', env, deps)
  function open(targets = {}) {
    showEditorContextMenu(635, 445, { closest: key => targets[key] })
    const menu = ctxMenu.get().el
    const rows = () => menu.querySelectorAll()
    const labels = () => rows().map(row => row.children[0].text)
    const pick = label => rows()[labels().indexOf(label)]
    const key = key => menu.events.keydown({ key, target: document.activeElement, preventDefault() {}, stopPropagation() {} })
    return { menu, labels, pick, key }
  }
  return { open, calls, document, proxy, deps, env, Element }
}

test('copy stays on first screen and paragraph commands round-trip by keyboard', () => {
  const { open, calls, document, proxy } = fixture()
  const { labels, pick, key, menu } = open()
  assert.ok(labels().length <= 8, labels().join(' / '))
  assert.equal(labels()[0], '复制')
  pick('段落格式').focus()
  key('ArrowRight')
  assert.deepEqual(labels().slice(1), BLOCK_COMMANDS.map(c => c.label))
  assert.equal(menu.style.top, '8px')
  key('End')
  assert.equal(document.activeElement.children[0].text, BLOCK_COMMANDS.at(-1).label)
  key('ArrowLeft')
  assert.equal(document.activeElement, pick('段落格式'))
  pick('段落格式').click()
  pick('标题 2').click()
  assert.deepEqual(calls, ['h2'])
  assert.equal(document.activeElement, proxy)
})

test('selection retains all formatting and Escape closes without dispatch', () => {
  const { open, calls, document, proxy } = fixture(true)
  const { labels, pick, key } = open()
  assert.ok(labels().length <= 8, labels().join(' / '))
  pick('文字格式').click()
  assert.deepEqual(labels().slice(1), INLINE_ITEMS.map(c => c.label))
  key('Escape')
  assert.equal(document.activeElement, proxy)
  assert.deepEqual(calls, [])
  open()
  pick('文字格式').click()
  pick('清除格式').click()
  assert.deepEqual(calls, ['clear-format'])
})

test('table and image keep direct actions and avoid unrelated paragraph rows', () => {
  const { open, Element, calls, deps } = fixture()
  const block = { dataset: { index: '0' } }
  const table = { dataset: {}, closest: () => null, rows: Array.from({ length: 3 }, () => ({ cells: [{}, {}] })) }
  const cell = { closest: () => table, parentElement: Object.assign(new Element(), { rowIndex: 1 }), cellIndex: 0, nextElementSibling: {} }
  const targets = { '.blk': block, table, 'td,th': cell }
  const { labels, pick } = open(targets)
  assert.ok(labels().length <= 13, labels().join(' / '))
  for (const label of ['下方加一行','上方加一行','删除此列','向右合并','本列居中']) assert.ok(pick(label))
  pick('整表对齐').click()
  assert.ok(pick('整表右对齐'))
  pick('返回').click()
  pick('向右合并').click()
  assert.deepEqual(calls.pop(), [0, { text: ['synthetic', 1, 0, 1, 1, 0], notice: 'merge' }, 1, table])
  open(targets).pick('向下合并').click()
  assert.deepEqual(calls.pop(), [0, { text: ['synthetic', 1, 0, 2, 0, 0], notice: 'merge' }, 1, table])
  const range = { table, r0: 1, c0: 0, r1: 2, c1: 1 }
  deps.tableState.cellRange = range
  open(targets)
  assert.equal(labels()[0], '合并单元格')
  pick('合并单元格').click()
  assert.deepEqual(calls.pop(), [0, { text: ['synthetic', 1, 0, 2, 1, 0], notice: 'merge' }, 1, table])
  assert.equal(deps.tableState.cellRange, range, 'the menu keeps the selection until the edit is confirmed and applied')
  deps.editorState.activeRaw = '![test](test.png) ![other](test.png)'
  const img = { isConnected: true, dataset: { rel: 'test.png' }, alt: 'test', style: {}, hasAttribute: () => false, getBoundingClientRect: () => ({width: 300}) }
  open({ ...targets, img })
  assert.ok(labels().length <= 13, labels().join(' / '))
  for (const label of ['编辑图注…','替换图片…','宽度 240 px','自定义宽度…','复制图片路径']) assert.ok(pick(label))
  pick('表格操作').click()
  assert.ok(pick('删除此行'))
  pick('返回').click()
  pick('宽度 240 px').click()
  assert.deepEqual(calls.pop(), [0, {
    text: '<img src="test.png" alt="test" width="240"> ![other](test.png)', notice: 'image',
  }, 1, img])
})

test('自定义宽度与预设共用图片转换，取消、输入无效和宽度不变均不提交', async () => {
  let value
  const { open, calls, deps } = fixture(false, { askText: async () => value, renderStats: () => {} })
  const img = { isConnected: true, dataset: { rel: 'a' }, style: {}, hasAttribute: () => false, getBoundingClientRect: () => ({ width: 480 }) }
  const pick = label => open({ '.blk': { dataset: { index: '0' } }, img }).pick(label).click()
  deps.editorState.activeRaw = '![图](a "原图")'
  for (value of [null, '32.5', '1601', '480']) {
    pick('自定义宽度…')
    await Promise.resolve()
    assert.equal(calls.length, 0)
  }
  pick('宽度 480 px')
  assert.equal(calls.length, 0)
  value = '720'
  pick('自定义宽度…')
  await Promise.resolve()
  const custom = calls.pop()
  pick('宽度 720 px')
  assert.deepEqual(calls.pop(), custom)
  assert.deepEqual(custom, [0, { text: '<img src="a" alt="图" title="原图" width="720">', notice: 'image' }, 1, img])
})

test('floating selection actions fit a short row and retain shortcut hints', () => {
  const { env, deps, calls, document, proxy } = fixture()
  let moves = 0, prevented = false
  const bar = load('writing-ui', env, deps).selectionBar(INLINE_ITEMS, selectionBlocks, deps.runInline, () => moves++)
  const visible = () => bar.children.filter(b => !b.hidden).map(b => b.dataset.action)
  const button = id => bar.children.find(b => b.dataset.action === id)
  const inline = ['bold', 'italic', 'inline-code', 'strike', 'highlight', 'link', 'clear-format', 'card']
  assert.deepEqual(visible(), ['block', ...inline])
  bar.onmousedown({ preventDefault() { prevented = true } })
  assert.ok(prevented)
  assert.ok(button('bold').title.includes(shortcutLabel('CmdOrCtrl+B')))
  for (const cmd of inline) button(cmd).click()
  assert.deepEqual(calls, inline)
  button('block').click()
  assert.deepEqual(visible(), ['block', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'quote'])
  assert.ok(button('h2').title.includes(shortcutLabel('CmdOrCtrl+2')))
  button('h2').click()
  assert.deepEqual(calls.pop(), { block: 'h2' })
  button('block').click()
  assert.equal(document.activeElement, proxy)
  assert.equal(moves, 2)
  assert.deepEqual(visible(), ['block', ...inline])
})

test('read-only image retains copy path without editing actions', () => {
  const { open } = fixture(true, { readOnly: true })
  const { labels, pick } = open({ '.blk': { dataset: { index: '0' } }, img: { dataset: { rel: 'test.png' } } })
  assert.deepEqual(labels(), ['复制图片路径', '更多操作'])
  pick('更多操作').click()
  assert.ok(pick('复制'))
  assert.ok(!pick('文字格式') && !pick('段落格式'))
})
