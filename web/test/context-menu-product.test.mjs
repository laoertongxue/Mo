import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { BLOCK_COMMANDS } from '../src/paragraph.ts'
import { INLINE_ITEMS } from '../src/editor/commands.ts'
import { shortcutLabel } from '../src/shortcuts.ts'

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
    mutateBlock: (index, apply) => calls.push([index, apply('synthetic')]),
    tableMerge: (...args) => args, paintCellRange: () => {},
    editImage: (src, url, occurrence, edit) => [src, url, occurrence, edit('token')],
    withImageWidth: (token, _, width) => [token, width],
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
  deps.tableState.cellRange = { table, r0: 1, c0: 0, r1: 2, c1: 1 }
  open(targets)
  assert.equal(labels()[0], '合并单元格')
  pick('合并单元格').click()
  assert.deepEqual(calls.pop(), [0, ['synthetic', 1, 0, 2, 1, 0]])
  assert.equal(deps.tableState.cellRange, null)
  const img = { isConnected: true, dataset: { rel: 'test.png' }, alt: 'test', style: {}, hasAttribute: () => false, getBoundingClientRect: () => ({width: 300}) }
  open({ ...targets, img })
  assert.ok(labels().length <= 13, labels().join(' / '))
  for (const label of ['编辑图注…','替换图片…','宽度 240 px','自定义宽度…','复制图片路径']) assert.ok(pick(label))
  pick('表格操作').click()
  assert.ok(pick('删除此行'))
  pick('返回').click()
  pick('宽度 240 px').click()
  assert.deepEqual(calls.pop(), [0, ['synthetic', 'test.png', 0, ['token', 240]]])
})

test('floating selection actions fit a short row and retain shortcut hints', () => {
  const { env, deps, calls } = fixture()
  const bar = load('writing-ui', env, deps).selectionBar(INLINE_ITEMS, deps.runInline)
  assert.ok(bar.children.length <= 6, String(bar.children.length))
  const bold = bar.children.find(b => b.dataset.action === 'bold')
  assert.ok(bold.title.includes(shortcutLabel('CmdOrCtrl+B')))
  bold.click()
  assert.deepEqual(calls, ['bold'])
})

test('read-only image retains copy path without editing actions', () => {
  const { open } = fixture(true, { readOnly: true })
  const { labels, pick } = open({ '.blk': { dataset: { index: '0' } }, img: { dataset: { rel: 'test.png' } } })
  assert.deepEqual(labels(), ['复制图片路径', '更多操作'])
  pick('更多操作').click()
  assert.ok(pick('复制'))
  assert.ok(!pick('文字格式') && !pick('段落格式'))
})
