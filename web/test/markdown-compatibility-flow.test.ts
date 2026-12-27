import { imageKey } from '../src/editor/image-tools.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { modules } from './sources.ts'
import { editTail, enqueueTabEdit } from '../src/editor/session.ts'
import { columnWidthChange, imageWidthChange, rewritePrompts } from '../src/editor/markdown-compatibility.ts'
import { isHtmlTable, tableMerge } from '../src/markup-edit.ts'

// 执行真实的拖动、整块编辑和撤销入口。只在内存模拟 DOM、确认选择和单块 IPC 历史。
const code = stripTypeScriptTypes(modules('editor/width-drag', 'editor/tables', 'editor/images', 'editor/replace-selection', 'editor/history'))
  .replace(/^import [^']*'[^']+';?/gm, '').replace(/^export /gm, '')
const prefix = '🙂前文\r\n\r\n'
const suffix = '\r\n\r\n尾文'
const md = '|a|b|\r\n|:-|---:|\r\n|甲|乙|\r\n'
const merge = (src: string) => ({ text: tableMerge(src, 1, 0, 1, 1), notice: 'merge' })
const noop = () => {}

class Element extends EventTarget {
  dataset: Record<string, string> = {}
  children: Element[] = []
  style = { width: '100px' }
  classList = { add: noop, remove: noop }
  isConnected = true
  closest = () => block
  querySelectorAll = () => this.children
  getBoundingClientRect = () => ({ width: 100, right: 100, bottom: 100, left: 0, top: 0 })
  appendChild = (node: Element) => this.children.push(node)
}
const block = new Element()
block.dataset.index = '1'

function editor(raw: string) {
  const owner = { id: 'test', path: '', rev: 0 }
  const docState = { curId: owner.id }
  const editorState = { activeBlock: 1, activeRaw: raw, caretRaw: 3, wholeDoc: false, lastEdit: null }
  const calls: string[] = []
  const prompts: string[] = []
  const undo: string[] = []
  const redo: string[] = []
  const content = new Element()
  const target = new Element()
  const c: any = {
    full: prefix + raw + suffix,
    content, target, editorState, docState, tabs: [owner], cur: () => owner, tid: () => docState.curId,
    enqueueTabEdit, editTail, readOnly: false, srcModeOn: true, proxy: { ime: {}, ta: { value: raw } }, editingSource: () => false,
    sourceOf: async () => editorState.activeRaw, blockMeta: () => ({ u16_start: prefix.length }),
    clearSpan: noop, placeProxySel: noop, syncSourceView: () => { c.split = editorState.activeRaw },
    window: new EventTarget(), document: { createElement: () => new Element(), getElementById: () => null },
    HTMLElement: Element, HTMLTableCellElement: Element, tableCellGridPos: () => ({ col: 0, colspan: 1 }),
    columnWidthChange, imageWidthChange, rewritePrompts, isHtmlTable, imageKey, calls, prompts,
    answer: () => true,
    askInApp: async (message: string) => {
      assert.ok(message.includes('撤销'))
      prompts.push(message)
      return c.answer()
    },
    invoke: async (cmd: string, args: any) => {
      calls.push(cmd)
      assert.equal(args.tab, owner.id)
      if (cmd === 'edit') {
        assert.equal(args.merge, false)
        assert.equal(args.start, prefix.length)
        assert.equal(args.end, prefix.length + editorState.activeRaw.length)
        if (c.fail) throw new Error('模拟写入失败')
        undo.push(c.full)
        redo.length = 0
        return c.full.slice(0, args.start) + args.text + c.full.slice(args.end)
      }
      assert.ok(cmd === 'undo' || cmd === 'redo')
      const [from, to] = cmd === 'undo' ? [undo, redo] : [redo, undo]
      if (!from.length) return null
      to.push(c.full)
      return from.pop()
    },
    applyEdit: (full: string) => {
      c.full = full
      owner.rev++
      editorState.activeRaw = full.slice(prefix.length, -suffix.length)
    },
  }
  runInNewContext(code + '\nthis.state = tableState', c)
  c.edit = (map: Function) => c.mutateBlock(1, map, () => 7, owner.id, target)
  return c
}

test('首次取消保留选区和原文，成功后才清选区。三种改写各自一笔撤销、重做，不再弹窗', async () => {
  for (const [raw, map, kind] of [
    [md, merge, 'merge'],
    [md, (src: string) => columnWidthChange(src, 0, 170, 0), 'columns'],
    ['图 ![甲](a) ![乙](a "原题")', (src: string) => imageWidthChange(src, 'a', 1, 240), 'image'],
  ] as const) {
    const c = editor(raw)
    const range = { table: c.target }
    if (kind === 'merge') c.state.cellRange = range
    c.answer = () => false
    await c.edit(map)
    assert.equal(c.editorState.activeRaw, raw)
    assert.equal(c.editorState.caretRaw, 3)
    assert.deepEqual(c.calls, [])
    assert.equal(c.cur().rev, 0)
    if (kind === 'merge') assert.equal(c.state.cellRange, range)
    c.answer = () => true
    await c.edit(map)
    const changed = map(raw).text
    assert.notEqual(changed, raw)
    assert.equal(c.full, prefix + changed + suffix)
    assert.equal(c.editorState.activeRaw, changed)
    assert.equal(c.editorState.caretRaw, 7)
    assert.equal(c.split, changed)
    assert.equal(c.state.cellRange, null)
    await c.doUndo()
    assert.equal(c.full, prefix + raw + suffix)
    assert.equal(c.split, raw)
    await c.doRedo()
    assert.equal(c.split, changed)
    await c.doUndo()
    await c.edit(map)
    assert.deepEqual(c.calls, ['edit', 'undo', 'redo', 'undo', 'edit'])
    assert.deepEqual(c.prompts, [rewritePrompts[kind].message, rewritePrompts[kind].message])
  }
})

test('已是 HTML、已有列宽、普通修改不占用首次提示。确认合并后首次写列宽仍要确认', async () => {
  const c = editor(md)
  await c.edit((src: string) => src)
  await c.edit((src: string) => columnWidthChange(src, 3, 120, 0))
  assert.deepEqual(c.calls, [])
  await c.edit((src: string) => src.replace('乙', '丙'))
  assert.deepEqual(c.prompts, [])
  await c.edit(merge)
  await c.edit((src: string) => columnWidthChange(src, 0, 120, 0))
  assert.deepEqual(c.prompts, [rewritePrompts.merge.message, rewritePrompts.columns.message])
  const html = '<img src="a" width="80"> ![图](a)'
  assert.equal(imageWidthChange(html, 'a', 0, 88).notice, undefined)
  assert.equal(imageWidthChange(html, 'a', 1, 88).notice, 'image')
  assert.equal(imageWidthChange(html, 'a', 2, 88).text, html)
  assert.equal(imageWidthChange('![图](a){width=88}', 'a', 0, 88).notice, undefined)
  assert.equal(columnWidthChange(md + '<!-- mo-cols: 120,0 -->', 0, 90, 0).notice, undefined)
  const table = '<table><tr><td>A</td></tr></table>'
  assert.equal(columnWidthChange(table + table, 0, 90, 1).notice, undefined)
})

test('确认时切标签、切只读、重挂、同标签换文档或原文变化均放弃，失败不记为已确认', async () => {
  for (const change of [
    (c: any) => { c.docState.curId = 'other' },
    (c: any) => { c.readOnly = true },
    (c: any) => { c.target.isConnected = false },
    (c: any) => { c.cur().path = 'other' },
    (c: any) => { c.editorState.activeRaw += '新输入' },
  ]) {
    const c = editor(md)
    c.answer = () => { change(c); return true }
    await c.edit(merge)
    assert.deepEqual(c.calls, [])
  }
  const c = editor(md)
  c.fail = true
  await assert.rejects(c.edit(merge), /模拟写入失败/)
  c.fail = false
  await c.edit(merge)
  assert.equal(c.prompts.length, 2)
})

function pointer(el: EventTarget, name: string, clientX: number) {
  el.dispatchEvent(Object.assign(new Event(name), { pointerId: 1, button: 0, clientX }))
}

test('图片和表格拖动共用预览回滚，轻触、指针取消、失焦及拒绝转换不写入', async () => {
  for (const image of [false, true]) {
    const c = editor(image ? '![图](a)' : md)
    const cell = new Element()
    if (image) {
      cell.dataset.rel = 'a'
      block.children = [cell]
      c.selectImage(cell)
    } else {
      const table = Object.assign(c.target, { rows: [{ children: [cell] }] })
      c.wireOneTable(1, table, 0, md)
    }
    const grip = (image ? c.content : cell).children[0]
    for (const event of ['pointercancel', 'blur', 'pointerup']) {
      pointer(grip, 'pointerdown', 100)
      pointer(c.window, 'pointermove', 150)
      assert.equal(cell.style.width, '150px')
      pointer(c.window, event, event === 'pointerup' ? 101 : 150)
      pointer(c.window, 'pointerup', 150)
      assert.equal(cell.style.width, '100px')
    }
    assert.equal(c.editorState.lastEdit, null)
    c.answer = () => { assert.equal(cell.style.width, '100px'); return false }
    pointer(grip, 'pointerdown', 100)
    pointer(c.window, 'pointermove', 150)
    pointer(c.window, 'pointerup', 150)
    await c.editorState.lastEdit
    assert.deepEqual(c.calls, [])
    assert.deepEqual(c.prompts, [rewritePrompts[image ? 'image' : 'columns'].message])
    c.answer = () => true
    pointer(grip, 'pointerdown', 100)
    pointer(c.window, 'pointerup', 150)
    await c.editorState.lastEdit
    assert.deepEqual(c.calls, ['edit'])
    assert.equal(c.split, image ? '<img src="a" alt="图" width="150">' : md + '<!-- mo-cols: 150,0 -->\r\n')
    await c.doUndo()
    assert.equal(c.split, image ? '![图](a)' : md)
  }
})
