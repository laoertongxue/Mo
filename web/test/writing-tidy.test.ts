import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { combineChanges, tidyProse, type TextChange } from '../src/writing.ts'
import { inTidyRange, offsetAfterTidy, tidyLines } from '../src/writing-tidy.ts'
import { functionSource } from './sources.ts'

function result(raw: string, changes: TextChange[]) {
  const c = combineChanges(raw, changes)
  return c ? raw.slice(0, c.start) + c.text + raw.slice(c.end) : raw
}

test('完整语法片段原样保留，仍能整理同一行的正文', () => {
  for (const part of [
    '`第3次,代码!`', '``嵌套`代码A``', '$公式A,中文!$', '$$公式B$$',
    '[甲A,乙!](https://site.test/甲B(a(b)) "标题C")',
    '[标题A](https://x.test/ "标题)文字B")', '![图A](local/图B.png)',
    '[甲A][定义B]', '[^注1]', '[[笔记X|别名B]]', '<https://example.test/甲A>',
    'https://example.test/内容A?x=中文B', 'www.test.org/甲A', 'a+b@test.org',
  ]) {
    const raw = '左A,甲 ' + part + ' 乙2次!'
    assert.equal(tidyProse(raw), '左 A，甲 ' + part + ' 乙 2 次！', part)
  }
  assert.equal(tidyProse('前A![图B](file.png)后C'), '前 A![图B](file.png)后 C')
  assert.equal(tidyProse('> - [x] 中文A,你好!'), '> - [x] 中文 A，你好！')
})

test('块内的复杂结构与未闭合语法保守跳过', () => {
  for (const raw of [
    '---\ntitle: 甲A\n---', '+++\na = "甲B"\n+++', '    代码A', '\t代码A', '甲A | 乙B',
    '> ```ts\n> 代码A\n> ```', '- ~~~\n  示例B\n  ~~~', '前缀`未闭合A\n续行B',
    '$$\n公式A,文字\n$$', '\\[\n公式B\n\\]', '前A $数学B\n后C$', '前A <a title="甲B">后C</a>',
    '[定义A]: https://e.test\n  "标题B"', '[多行A](url\n "标题B")', '正文A [未闭合B',
    '[标签A](路径B', 'https://site.test/名A，名B', '联系a@b.org', '文字A\\!转义B',
  ]) assert.equal(tidyProse(raw), raw)
})

test('幂等、硬换行、混合换行、非 BMP 汉字和 UTF-16 光标换算', () => {
  const raw = '😀𠀀A , 中?  \r\n句 。   子B\n\n第2次!'
  const rows = tidyLines(raw)
  assert.deepEqual(rows.map(row => row.line), [1, 2, 4])
  const changes = rows.flatMap(row => row.changes)
  const formatted = result(raw, changes)
  assert.equal(formatted, '😀𠀀 A，中？  \r\n句。子 B\n\n第 2 次！')
  assert.equal(tidyProse(formatted), formatted)
  assert.equal(offsetAfterTidy(raw.indexOf('子'), changes), formatted.indexOf('子'))
  assert.equal(offsetAfterTidy(raw.length, changes), formatted.length)
})

test('只取选区内部的差异，边界不补空格，不把选区截断当作句末', () => {
  const raw = '甲A选中1次,English `代码B` [链接C](url) 乙2丙'
  const rows = tidyLines(raw, 0, 7)
  const clip = (start: number, end: number) =>
    result(raw, inTidyRange(rows, { start, end }).flatMap(row => row.changes))
  assert.equal(clip(1, raw.indexOf('English')), raw.replace('A选中1次', 'A 选中 1 次'))
  assert.equal(clip(raw.indexOf('代码'), raw.indexOf('乙')), raw)
  assert.equal(clip(raw.indexOf('链接'), raw.indexOf('丙')), raw.replace('乙2', '乙 2'))
  assert.equal(clip(0, 1), raw)
  assert.equal(rows[0].line, 7)
})

// 运行实际编辑入口、排队和 UTF-16 换算。仅替换 Tauri、窗口和预览的用户决策。
function load(ctx: any, file: string, ...names: string[]) {
  runInNewContext(stripTypeScriptTypes(names.map(name => functionSource(file, name)).join('\n')), ctx)
}
function editor() {
  const blocks = ['前A', '代码B', '表格C', '定义D', '😀第2次,继续!', '末尾E']
  const kinds = [0, 5, 10, 12, 0, 0]
  const raw = blocks.join('\r\n\r\n')
  const tab = { id: 'a', rev: 8 }
  const noop = () => {}
  const ta = { selectionStart: 0, selectionEnd: 0, focus: noop,
    setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b } }
  const ctx: any = {
    editorState: {
      v: {
        metaCount: () => blocks.length, ensureBlockVisible: noop,
        metaAt: (i: number) => blocks[i] && { kind: kinds[i], u16_start: raw.indexOf(blocks[i]), start_line: 2*i+1 },
      },
      activeBlock: 0, activeRaw: blocks[0], viewMode: 'wysiwyg',
    },
    cur: () => tab, tab, selection: {}, raw, edits: [], editTail: new Map(), editInflight: 0,
    editingSource: () => ctx.editorState.viewMode === 'source', modalLayerOpen: () => false,
    proxy: { ta, ime: {} }, srcMode: { ...ta }, sourceState: { srcRaw: raw },
    readOnly: false, KIND: { H4: 4, QUOTE: 8, LIST: 7 }, tidyLines, combineChanges, offsetAfterTidy,
    clearSpan: () => { ctx.cleared = true }, syncWholeSelection: noop, renderStats: noop,
    applyEdit: () => { tab.rev++ }, syncSourceView: () => { ctx.sourceState.srcRaw = ctx.raw },
    sourceOf: (i: number) => blocks[i], activateBlock: noop,
    reportFailure: (e: string) => { ctx.failure = e },
    invoke: async (cmd: string, args: any) => {
      if (cmd === 'get_document_text') return ctx.raw
      assert.equal(cmd, 'edit')
      assert.ok(ctx.editTail.has(tab.id))
      ctx.edits.push(args)
      ctx.raw = result(ctx.raw, [args])
    },
    showTidyPreview: async (snapshot: string, rows: any[], range: any, block: any, apply: any) => {
      assert.equal(ctx.editTail.size, 0)
      assert.equal(snapshot, raw)
      ctx.preview = { rows, range, block }
      await ctx.beforeConfirm?.()
      if (ctx.cancel) return
      const selected = range ? inTidyRange(rows, range) : rows
      await apply(selected.flatMap(row => row.changes))
    },
  }
  load(ctx, 'proxy', 'unitWidth', 'normToRaw', 'rawToNorm')
  load(ctx, 'editor/session', 'enqueueTabEdit')
  load(ctx, 'editor/writing-actions', 'tidyPosition', 'tidyDocument')
  return ctx
}

test('预览和取消不入编辑队列、不清选区、不增加版本，确认仅有一笔非合并编辑', async () => {
  const c = editor()
  c.cancel = true
  const raw = c.raw
  await c.tidyDocument()
  assert.equal(c.failure, undefined)
  assert.deepEqual(c.preview.rows.map((row: any) => row.line).join(','), '1,9,11')
  assert.equal(c.raw, raw)
  assert.equal(c.tab.rev, 8)
  assert.equal(c.cleared, undefined)
  assert.equal(c.editorState.lastEdit, undefined)
  c.cancel = false
  await c.tidyDocument()
  assert.equal(c.failure, undefined)
  assert.equal(c.edits.length, 1)
  assert.equal(c.edits[0].merge, false)
  assert.equal(c.raw, raw.replace('前A', '前 A').replace('第2次,继续!', '第 2 次，继续！').replace('末尾E', '末尾 E'))
  const { start, end, text } = c.edits[0]
  assert.equal(c.raw.slice(0, start) + raw.slice(start, end) + c.raw.slice(start + text.length), raw)
})

test('分栏源码选区按 CRLF 换算，正文反向跨块选区避开保护块', async () => {
  const c = editor()
  const expected = c.raw.replace('第2次,继续!', '第 2 次，继续！')
  c.editorState.viewMode = 'split'
  c.editorState.splitLastSource = true
  const norm = c.raw.replaceAll('\r\n', '\n')
  c.srcMode.selectionStart = norm.indexOf('第')
  c.srcMode.selectionEnd = norm.indexOf('!') + 1
  await c.tidyDocument()
  assert.equal(c.raw, expected)
  assert.equal(c.srcMode.selectionStart, expected.replaceAll('\r\n', '\n').indexOf('！') + 1)
  const w = editor()
  w.selection.spanSel = { aBlock: 5, aRaw: 0, fBlock: 0, fRaw: 1 }
  await w.tidyDocument()
  assert.equal(w.raw, expected)
  assert.equal(w.edits.length, 1)
})

test('只读、组字、切走再切回、版本变化和原文被替换均不提交', async () => {
  for (const invalidate of [
    (c: any) => { c.readOnly = true }, (c: any) => { c.editorState.srcComposing = true },
    (c: any) => { c.proxy.ime.isComposing = true }, (c: any) => { c.editorState.historyVisit = {} },
    (c: any) => { c.tab.rev++ }, (c: any) => { c.raw += '新内容' }, (c: any) => { c.cur = () => null },
  ]) {
    const c = editor()
    c.beforeConfirm = () => invalidate(c)
    await c.tidyDocument()
    assert.equal(c.edits.length, 0)
    assert.equal(c.cleared, undefined)
    assert.match(c.failure, /重新预览/)
  }
})

test('同块选区仅显示选区内的差异，全选取消恢复整篇选择状态', async () => {
  const c = editor()
  const before = c.raw
  c.editorState.activeBlock = 4
  c.editorState.activeRaw = '😀第2次,继续!'
  c.proxy.ta.setSelectionRange(2, 5)
  await c.tidyDocument()
  assert.equal(c.raw, before.replace('第2次', '第 2 次'))
  const w = editor()
  w.cancel = true
  w.editorState.wholeDoc = true
  w.proxy.ta.setSelectionRange(0, w.raw.replaceAll('\r\n', '\n').length)
  w.beforeConfirm = () => { w.editorState.wholeDoc = false }
  await w.tidyDocument()
  assert.equal(w.editorState.wholeDoc, true)
  assert.equal(w.tab.whole, true)
  assert.equal(w.edits.length, 0)
})

// 用小型控件替身执行预览的事件处理器，包括默认范围和确认前的最后一次筛选。
function preview(raw: string, selection: any, apply: (changes: TextChange[]) => Promise<void>) {
  const elements: any[] = []
  const ctx: any = {
    inTidyRange,
    Option: class { value: string; constructor(_label: string, value: string) { this.value = value } },
    document: {
      body: { append() {} },
      createElement(tag: string) {
        const el: any = {
          tag, dataset: {}, children: [], append(...parts: any[]) { el.children.push(...parts) },
          add(option: any) { el.value ??= option.value }, replaceChildren() { el.children = [] },
          setAttribute() {}, showModal() {}, close() { el.onclose() }, remove() {},
        }
        elements.push(el)
        return el
      },
    },
  }
  load(ctx, 'writing-tidy-preview', 'button', 'comparison', 'showTidyPreview')
  const done = ctx.showTidyPreview(raw, tidyLines(raw), selection, { start: 0, end: 2 }, apply)
  return {
    done, elements, scope: elements.find(el => el.tag === 'select'),
    confirm: elements.find(el => el.dataset.action === 'apply'),
    cancel: elements.find(el => el.dataset.action === 'cancel'),
  }
}

test('预览可切换范围、逐行排除和取消，空范围禁用，连按确认只应用一次', async () => {
  const raw = '甲A\n乙B,丙\n丁C'
  const calls: string[] = []
  const apply = async (changes: TextChange[]) => { calls.push(result(raw, changes)) }
  const empty = preview(raw, { start: 0, end: 1 }, apply)
  assert.equal(empty.scope.value, 'selection')
  assert.equal(empty.confirm.disabled, true)
  empty.cancel.onclick()
  await empty.done
  assert.deepEqual(calls, [])
  const dialog = preview(raw, null, apply)
  assert.equal(dialog.scope.value, 'all')
  assert.deepEqual(dialog.elements.filter(el => el.tag === 'del').map(el => el.textContent), [','])
  assert.deepEqual(dialog.elements.filter(el => el.tag === 'ins').map(el => el.textContent), [' ', ' ', '，', ' '])
  const first = dialog.elements.find(el => el.tag === 'input')
  first.checked = false
  first.onchange()
  dialog.scope.value = 'block'
  dialog.scope.onchange()
  assert.equal(dialog.confirm.disabled, true)
  dialog.scope.value = 'all'
  dialog.scope.onchange()
  await Promise.all([dialog.confirm.onclick(), dialog.confirm.onclick(), dialog.done])
  assert.deepEqual(calls, ['甲A\n乙 B，丙\n丁 C'])
})
