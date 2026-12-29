import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { insideInlineCode } from '../src/editor-context.ts'
import { BLOCK_COMMANDS, rewrite } from '../src/paragraph.ts'
import { shortcutLabel } from '../src/shortcuts.ts'
import { detectSlash, filterSlashItems, slashLayout } from '../src/slash-menu.ts'
import { diagrams } from '../src/writing.ts'
import { functionSource } from './sources.ts'

test('三个分组保留所有命令，常用项排在各组前面', () => {
  const items = filterSlashItems('')
  const ids = items.map(i => i.cmd)
  assert.deepEqual(ids.toSorted(), [...BLOCK_COMMANDS.map(i => i.cmd), ...diagrams.map(i=>i.cmd), 'image','link','toc'].sort())
  assert.deepEqual(items.filter((i, n) => i.group !== items[n - 1]?.group).map(i => i.group), ['基础', '插入', '图表'])
  assert.deepEqual(ids.slice(0, 6), ['h1', 'h2', 'h3', 'ul', 'ol', 'task'])
  assert.equal(filterSlashItems('插入')[0].cmd, 'table')
  assert.equal(filterSlashItems('图表')[0].cmd, 'mermaid-mindmap')
  assert.equal(BLOCK_COMMANDS[3].cmd, 'h4')
  assert.equal(diagrams[0].cmd, 'mermaid-flow')
})

test('行首命令支持中文关键词、英文命令名及快捷键，忽略行内路径', () => {
  for (const [query, id] of [['表格', 'table'], ['TaBlE', 'table'], ['思维导图', 'mermaid-mindmap'],
    ['脑图', 'mermaid-mindmap'], ['标题2', 'h2'], ['待办', 'task'], ['TODO', 'task'],
    [shortcutLabel('CmdOrCtrl+3'), 'h3']]) {
    const source = '前文\n/' + query
    assert.equal(filterSlashItems(detectSlash(source, source.length)!.query)[0].cmd, id)
  }
  assert.equal(filterSlashItems('mermaid').length, diagrams.length)
  for (const item of filterSlashItems('')) {
    for (const query of [item.cmd, item.cmd.replace(/^mermaid-/, ''), item.label.split(' · ')[0]]) {
      assert.equal(filterSlashItems(query)[0]?.cmd, item.cmd, query)
    }
  }
  assert.deepEqual(filterSlashItems('不存在的命令'), [])
  for (const s of ['见 /表格', '/usr/bin', 'https://abc', '/关键词 后文']) assert.equal(detectSlash(s, s.length), null)
})

test('定位优先下方，贴边时翻转并限高，短结果无需翻转', () => {
  const pos = (left: number, top: number, h = 1000) => slashLayout({ left, top, height: 20 }, 252, h, 1000, 600)
  assert.deepEqual(pos(751, 100), { left: 740, top: 126, maxHeight: 300 })
  assert.deepEqual(pos(0, 550), { left: 8, top: 244, maxHeight: 300 })
  assert.deepEqual(pos(300, 450, 80), { left: 300, top: 476, maxHeight: 80 })
  for (let y = 8; y <= 572; y++) {
    const { top, maxHeight } = pos(400, y)
    assert.ok(top >= 8 && top + maxHeight <= 592)
    assert.ok(top >= y + 26 || top + maxHeight <= y - 6)
  }
})

// 运行实际菜单、键盘处理与标签编辑队列，用固定尺寸的内存节点代替 WebKit 排版。
const code = stripTypeScriptTypes([
  functionSource('slash-menu', 'createSlashMenu'), functionSource('ime', 'isEnterKey'),
  functionSource('editor/session', 'enqueueTabEdit'), functionSource('editor/block-source', 'eolOf'),
  ...['slashAnchor', 'watchSlashCaret', 'refreshSlashMenu', 'handleSlashKey', 'applySlashCommand']
    .map(fn => functionSource('editor/completion', fn)),
].join('\n'))

function setup() {
  const noop = () => {}
  const events = new EventTarget()
  const rows: any[] = []
  const make = (tag: string) => {
    const el: any = Object.assign(new EventTarget(), {
      style: {}, dataset: {}, scrollTop: 0, offsetWidth: 252, scrollHeight: 900,
      clientHeight: 298, offsetHeight: tag === 'button' ? 32 : 300, offsetTop: rows.length * 32 + 28,
      setAttribute(name: string, value: string) { this[name] = value }, appendChild: noop,
      classList: { add: () => el.className = 'on', remove: () => el.className = '' },
    })
    if (tag === 'button') rows.push(el)
    Object.defineProperty(el, 'innerHTML', { set: () => { rows.length = 0 } })
    return el
  }
  const ta = Object.assign(new EventTarget(), { value: '/', focus: noop, selectionStart: 1, selectionEnd: 1 })
  const rect = { left: 751, top: 120, height: 22 }
  const state: any = { activeBlock: -1, wholeDoc: true, activeRaw: '', v: { metaCount: () => +!state.wholeDoc } }
  const writes: any[] = []
  class Observer { observe() {} disconnect() {} }
  const ctx: any = {
    document: { createElement: make, body: { appendChild: noop } }, window: { innerWidth: 1920, innerHeight: 900 },
    ResizeObserver: Observer, MutationObserver: Observer, scroller: events, content: {}, proxy: { ta, ime: {} },
    caretEl: { getBoundingClientRect: () => rect }, slashLayout, shortcutLabel, filterSlashItems, detectSlash,
    editorState: state, editTail: new Map(), editInflight: 0, srcModeOn: false, readOnly: false,
    docState: { curId: 'test' }, tid: () => 'test', blockMeta: (_, index) => index === 0 ? { u16_start: 0 } : undefined,
    insideInlineCode, wikilinkMenu: { hide: noop }, KIND: { CODE: 1, HTML: 2, TABLE: 3 }, diagrams, rewrite,
    applyEdit: noop, syncSourceView: noop, normalizeSource: s => s, normToRaw: (_, i) => i,
    invoke(command, args) { assert.equal(command, 'edit'); writes.push(args) },
  }
  runInNewContext(code + '\nlet dismissed; this.slashMenu = createSlashMenu(applySlashCommand, watchSlashCaret)', ctx)
  const menu = ctx.slashMenu
  const refresh = (text: string) => {
    ta.value = text
    ctx.refreshSlashMenu(text, text.length)
  }
  const key = (key: string, code = key) => ctx.handleSlashKey({ key, code, preventDefault: noop })
  return { ctx, state, menu, rows, ta, refresh, key, rect, writes }
}

test('空稿首帧贴光标，回包不重置方向键，翻转不抢选择，过滤或重新打开时回顶', () => {
  const { menu, rect, rows, ta, refresh, key } = setup()
  refresh('/')
  assert.equal(menu.el.style.left, '751px')
  assert.equal(menu.el.style.top, '148px')
  assert.equal(rows[0]['aria-selected'], 'true')
  assert.equal(menu.el.scrollTop, 0)
  ta.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowUp' }))
  assert.ok(menu.el.scrollTop > 0)
  rect.top = 810
  refresh('/')
  assert.equal(menu.el.style.top, '444px')
  assert.equal(menu.current().cmd, rows.at(-1).dataset.cmd)
  assert.deepEqual(rows.filter(b => b.className === 'on' && b['aria-selected'] === 'true'), [rows.at(-1)])
  key('ArrowDown')
  assert.equal(menu.el.scrollTop, 0)
  key('ArrowUp')
  refresh('/标题')
  assert.equal(menu.el.scrollTop, 0)
  assert.equal(rows.length, 6)
  key('Escape')
  refresh('/标题')
  assert.ok(!menu.open)
  refresh('/')
  assert.equal(menu.el.scrollTop, 0)
  assert.equal(menu.current().cmd, 'h1')
  refresh('/未知命令')
  assert.ok(!menu.open && !key('Enter'))
})

test('快速输入时忽略旧回包，空稿首次确认在第 0 块落地，切标签时取消', async () => {
  for (const changeTab of [false, true]) {
    const { state, menu, ctx, writes, refresh, key } = setup()
    const first = Promise.withResolvers<void>()
    state.lastEdit = ctx.enqueueTabEdit('test', async () => {
      await first.promise
      Object.assign(state, { wholeDoc: false, activeBlock: 0, activeRaw: '/标题' })
      ctx.refreshSlashMenu('/标题', 3)
    })
    refresh('/标题')
    key('ArrowDown')
    ctx.refreshSlashMenu('/', 1)
    assert.equal(menu.current().cmd, 'h2')
    assert.equal(key('Unidentified', 'Enter'), true)
    if (changeTab) ctx.docState.curId = 'other'
    first.resolve()
    await state.lastEdit
    assert.equal(writes.length, changeTab ? 0 : 1)
    if (!changeTab) assert.deepEqual({ ...writes[0] }, { tab: 'test', start: 0, end: 3, text: '## ', placeholder: false })
    assert.ok(!menu.open)
  }
})

test('从文末打开，Tab 和鼠标选择都只替换当前查询一次，保留导图续写占位', async () => {
  for (const pointer of [false, true]) {
    const { state, ctx, rows, refresh, key, writes, menu } = setup()
    const base = '前文😀\n\n'
    Object.assign(state, { activeBlock: 1, wholeDoc: false, activeRaw: '/图表' })
    ctx.blockMeta = (_, i) => i === 1 ? { u16_start: base.length } : undefined
    refresh('/图表')
    if (pointer) {
      rows[1].dispatchEvent(new Event('pointermove'))
      assert.equal(menu.current().cmd, 'mermaid-flow')
      rows[1].dispatchEvent(Object.assign(new Event('mousedown'), { button: 0 }))
    } else key('Tab')
    await state.lastEdit
    assert.equal(writes.length, 1)
    const diagram = diagrams.find(d => d.cmd === (pointer ? 'mermaid-flow' : 'mermaid-mindmap'))!
    assert.deepEqual({ ...writes[0] }, { tab: 'test', start: base.length, end: base.length + 3,
      text: diagram.text + '\n\n\u200b', placeholder: true })
    assert.ok(!menu.open)
  }
})

test('代码、行内代码、源码模式、只读、组字和非折叠选区都不拦截 Enter', () => {
  for (const guard of ['code', 'inline', 'source', 'readonly', 'ime', 'selection']) {
    const { ctx, state, ta, menu, refresh, key } = setup()
    if (guard === 'code') { state.activeBlock = 0; ctx.blockMeta = () => ({ kind: ctx.KIND.CODE }) }
    if (guard === 'source') state.viewMode = 'source'
    if (guard === 'readonly') ctx.readOnly = true
    if (guard === 'ime') ctx.proxy.ime.isComposing = true
    if (guard === 'selection') ta.selectionStart = 0
    refresh(guard === 'inline' ? '`行内\n/' : '/')
    assert.ok(!menu.open && !key('Enter'), guard)
  }
})
