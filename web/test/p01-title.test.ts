import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
import * as title from '../src/document-title.ts'
import * as guards from '../src/save-state.ts'
import { draftKeyFor, draftKeysToRetire } from '../src/draft-key.ts'

const source = stripTypeScriptTypes([
  functionSource('ui/tabs', 'renderTabs'),
  functionSource('ui/tabs', 'editTabTitle'),
  functionSource('documents/files', 'renameCurrentDoc'),
  ...['saveTab', 'doSaveAs'].map(n => functionSource('documents/save', n)),
  ...['fmtTime', 'saveFeedback'].map(n => functionSource('app/status', n)),
].join('\n'))

function setup(path = '') {
  const t: any = { id: '1', blocks: [], path, dirty: false, rev: 0, savedAt: 0 }
  const noop = () => {}
  let field: any
  const tab = { prepend: el => { field = el }, scrollIntoView: noop, querySelector: () => field }
  const events: string[] = []
  const ctx: any = {
    ...title, ...guards, draftKeyFor, draftKeysToRetire, editorState: {}, tabs: [t], cur: () => t,
    docState: { curId: t.id }, statusState: {}, configState: { prefs: {} }, editTail: new Map(),
    proxy: { ta: { focus: () => events.push('focus') }, ime: {} },
    document: { querySelector: () => tab, createElement: () => ({
      focus: noop, setAttribute: noop, setSelectionRange: noop, remove: () => { field = null },
      setCustomValidity(message) { this.error = message }, reportValidity() { return !this.error },
    }) },
    writeDraft: async t => events.push('保护 ' + (t.draftTitle || '未命名')),
    updateTitle: noop, updateCrumb: noop, renderTabBar: noop, rememberReading: noop, readingViews: {},
    armSaveCadence: noop, rememberRecent: noop, refreshLibrary: noop, renderStats: noop,
    splitInputBurst: noop, rememberPosition: noop, forgetPosition: noop,
    invoke: async cmd => { throw Error('Unexpected ' + cmd) },
    updateDirtyUI: () => events.push(ctx.saveFeedback(t, ctx.protectedAt, ctx.failed, false)),
    documentAlert: (_t, _kind, _msg, retry) => { ctx.failed = true; ctx.retry = retry },
    retireDraft: () => { ctx.failed = false; ctx.protectedAt = undefined },
  }
  runInNewContext(source, ctx)
  const key = (key, isComposing = false) => field.onkeydown({ key, isComposing, preventDefault: noop, stopPropagation: noop })
  return { ctx, t, events, input: () => field, key }
}

test('当前标签 F2、铅笔、未命名单击进入标题，方向键保留标签导航', () => {
  const { ctx } = setup()
  const node = () => ({
    children: [] as any[], dataset: {}, querySelectorAll: () => [], contains: () => false,
    querySelector(selector) { return this.children.find(el => '.' + el.className === selector) },
    append(...items) { this.children.push(...items) }, appendChild(el) { this.append(el) },
    insertBefore(el, ref) { this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, el) },
    setAttribute() {}, removeAttribute() {}, scrollIntoView() {},
  })
  ctx.document.createElement = node
  const host = node()
  const actions: string[] = []
  ctx.renderTabs(host, [{ id: 'a', title: '未命名', untitled: true }, { id: 'b', title: '已有' }], 'a',
    id => actions.push('select ' + id), () => assert.fail(), (id, inline) => actions.push(id + '/' + inline))
  const main = host.children[0].querySelector('.tab-main')
  main.onkeydown({ key: 'F2', preventDefault() {} })
  host.children[0].querySelector('.tab-rename').onclick()
  main.onclick()
  main.onkeydown({ key: 'ArrowRight', preventDefault() {} })
  assert.deepEqual(actions, ['a/true', 'a/true', 'a/true', 'select b'])
})

test('标题组字、无效路径、回车、取消和跳过均不产生正文编辑', async () => {
  const { ctx, t, input, key, events } = setup()
  const id = draftKeyFor(t)
  const name = ctx.renameCurrentDoc()
  input().value = '今日'
  key('Enter', true)
  assert.ok(input())
  input().value = '../越界'
  key('Enter')
  assert.ok(input().error)
  input().value = '  今日小记  '
  key('Enter')
  await name
  assert.equal(title.documentName(t), '今日小记')
  assert.equal(t.path, '')
  assert.equal(draftKeyFor(t), id)
  const cancel = ctx.renameCurrentDoc()
  input().value = '放弃'
  key('Escape')
  await cancel
  assert.equal(t.draftTitle, '今日小记')
  const skip = ctx.renameCurrentDoc()
  input().value = '  '
  key('Enter')
  await skip
  assert.equal(title.documentName(t), '未命名')
  assert.deepEqual([t.dirty, t.rev, events], [true, 2, ['focus', '保护 今日小记', 'focus', 'focus', '保护 未命名']])
})

test('已有文件失焦不改名，回车只调用文件重命名', async () => {
  const { ctx, t, input, key } = setup('/notes/原文.md')
  const cancel = ctx.renameCurrentDoc(true)
  input().value = '错误名字'
  input().onblur()
  await cancel
  assert.equal(t.path, '/notes/原文.md')
  const calls: string[] = []
  ctx.invoke = async (cmd, args) => { calls.push(cmd); return '/notes/' + args.newName + '.md' }
  const rename = ctx.renameCurrentDoc(true)
  input().value = '定稿'
  key('Enter')
  await rename
  assert.deepEqual(calls, ['rename_document'])
  assert.deepEqual([t.path, t.dirty, t.rev], ['/notes/定稿.md', false, 0])
})

test('另存为使用建议名，取消和失败保留草稿，重试以原生选择为准', async () => {
  const { ctx, t, events } = setup()
  Object.assign(t, { draftTitle: '笔记', dirty: true, rev: 2 })
  const id = draftKeyFor(t)
  ctx.protectedAt = 123
  const replies = [null, new Error('只读'), { path: '/chosen/不同名字.md' }]
  const requests: string[] = []
  ctx.invoke = async (cmd, args) => {
    requests.push(cmd + '/' + args.suggestedName)
    const result = replies.shift()
    if (result instanceof Error) throw result
    return result
  }
  const saving = ctx.doSaveAs()
  assert.equal(events.at(-1), '保存中…')
  assert.equal(await ctx.doSaveAs(), false)
  assert.equal(await saving, false)
  assert.equal(events.at(-1), '草稿已保护 · 未保存为文件')
  assert.equal(await ctx.doSaveAs(), false)
  assert.equal(events.at(-1), '保存失败 · 草稿已保护')
  assert.deepEqual([draftKeyFor(t), t.path, t.draftTitle, t.dirty], [id, '', '笔记', true])
  assert.equal(await ctx.retry(), true)
  assert.deepEqual(requests, Array(3).fill('save_document_as/笔记'))
  assert.deepEqual([t.path, t.draftTitle, t.dirty], ['/chosen/不同名字.md', undefined, false])
  assert.match(events.at(-1)!, /^已保存 · /)
})

test('文件修改、草稿保护失败和保存成功分开显示', async () => {
  const { ctx, t, events } = setup('/notes/a.md')
  Object.assign(t, { dirty: true, rev: 1 })
  assert.equal(ctx.saveFeedback(t), '修改未保存')
  assert.equal(ctx.saveFeedback(t, 123, false, true), '草稿保护失败 · 修改未保存')
  assert.equal(ctx.saveFeedback(t, 123), '草稿已保护 · 修改未保存')
  ctx.invoke = async () => ({ path: t.path })
  assert.equal(await ctx.saveTab(t, false), true)
  assert.equal(events[0], '保存中…')
  assert.match(events.at(-1)!, /^已保存 · /)
})
