import { functionSource } from './sources.ts'
// Execute the actual lifecycle functions with a controllable IPC boundary.
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import * as guards from '../src/save-state.ts'

const code = stripTypeScriptTypes([
  functionSource('documents/session', 'cur'),
  functionSource('documents/lifecycle', 'tabTitle'),
  ...['queueDraft','retireDraft','clearProtection'].map(name => functionSource('documents/lifecycle',name)),
  ...['writeDraft','maybeOfferDraft','showDraftBanner'].map(name => functionSource('documents/drafts',name)),
  ...['documentAlert','clearDocumentAlert'].map(name => functionSource('app/status',name)),
  functionSource('documents/save', 'saveTab'),
  functionSource('documents/save', 'doSaveAs'),
  functionSource('documents/tabs', 'closeTab'),
  functionSource('documents/lifecycle', 'onCloseRequested'),
  functionSource('editor/session', 'enqueueTabEdit'),
  functionSource('sync/documents', 'syncCurrent'),
].join('\n'))

function setup() {
  const noop = () => {}
  const a = { blocks: [], id: 'a', rev: 1, path: 'a.md', dirty: true }
  const b = { blocks: [], id: 'b', rev: 2, path: 'b.md', dirty: true }
  const calls: string[] = []
  const nodes = new Map()
  function element() {
    return {
      id: '', dataset: {}, children: [] as any[], setAttribute: noop,
      append(...items: any[]) {this.children.push(...items); items.forEach(item => nodes.set(item.id,item))},
      appendChild(item: any) {this.append(item)},
      remove() {nodes.delete(this.id)},
      replaceChildren() {this.children = []},
      querySelectorAll() {return this.children.slice(1)},
    }
  }
  const ctx: any = {
    splitInputBurst: noop, rememberPosition: noop, forgetPosition: noop,
    nodes, document: {querySelector: noop, createElement: element, body: element(), getElementById: id => nodes.get(id)},
    insertBanner: bar => nodes.set(bar.id, bar), scheduleIdle: noop, offerAutosaveOnce: noop,
    draftTails: new Map(), draftProtectedAt: new WeakMap(), updateDirtyUI: noop,
    ...guards, tabs: [a,b], curId: 'a', dirty: true, lastSavedAt: 12, closePrompt: false,
    editTail: new Map(), editInflight: 0, autoSyncing: false, settings: {sync:{}}, prefs: {},
    askSave: async () => 'save', gotoTab: async id => {ctx.curId = id},
    draftKeyFor: t => t.path, draftKeysToRetire: () => ['draft'], readingViews: {},
    sessionStorage: { setItem: () => calls.push('session') },
    updateTitle: noop, renderTabBar: noop, refreshLibrary: noop, rememberRecent: noop,
    rememberReading: noop, updateCrumb: noop, armSaveCadence: noop, renderStats: noop,
    applyDocumentText: () => calls.push('apply'), reportFailure: e => {throw Error(e)},
    invoke: async cmd => {
      calls.push(cmd)
      if (cmd.startsWith('save_document') || cmd === 'sync_document') {
        await ctx.during()
        return {path:'new.md', action:'downloaded', remote_text:'remote'}
      }
    },
    during: noop,
  }
  ctx.docState = ctx
  ctx.configState = ctx
  ctx.statusState = ctx
  ctx.editorState = ctx
  runInNewContext(code, ctx)
  return {a,b,ctx,calls}
}

for (const path of ['a.md','']) {
  for (const close of ['closeTab','onCloseRequested']) {
    for (const pending of [true,false]) {
      const {a,ctx,calls} = setup()
      a.path = path
      ctx.during = () => { if (pending) ctx.editTail.set('a',new Promise(() => {})); else a.rev++ }
      await ctx[close]('a')
      assert.ok(calls.includes(path ? 'save_document' : 'save_document_as'))
      assert.ok(a.dirty)
      assert.ok(!calls.some(c => c.startsWith('close_') || c === 'delete_draft'))
    }
  }
}
{
  const {a,b,ctx,calls} = setup()
  ctx.during = () => {ctx.curId = 'b'}
  assert.equal(await ctx.doSaveAs(), true)
  assert.equal(a.path, 'new.md')
  assert.equal(a.dirty, false)
  assert.ok(b.dirty && ctx.dirty)
  assert.equal(ctx.lastSavedAt,12)
  assert.ok(!calls.includes('session'))
}
{
  const {a,ctx,calls} = setup()
  ctx.askSave = async () => ctx.curId === 'a' ? 'discard' : 'cancel'
  await ctx.onCloseRequested()
  assert.deepEqual(calls, [])
  ctx.askSave = async () => 'save'
  ctx.during = () => {if (ctx.curId === 'b') {a.rev++; a.dirty = true}}
  await ctx.onCloseRequested()
  assert.ok(!calls.includes('close_main_window'))
}
{
  const {a,ctx,calls} = setup()
  const order: number[] = []
  await Promise.all([1,2].map(i => ctx.enqueueTabEdit('a',async () => {order.push(i)})))
  assert.deepEqual(order,[1,2])
  assert.equal(ctx.editTail.size,0)
  await ctx.onCloseRequested()
  assert.equal(calls.at(-1),'close_main_window')
  assert.equal(a.dirty,false)
}
{
  const {a,ctx,calls} = setup()
  a.dirty = false
  ctx.during = () => {a.rev++; a.dirty = true}
  await ctx.syncCurrent()
  assert.deepEqual(calls,['sync_document'])
}
{
  const {a,ctx,calls} = setup()
  a.dirty = false
  ctx.settings.sync.auto = ctx.settings.sync.enabled = true
  ctx.invoke = async (cmd, args) => {
    calls.push(cmd)
    if (cmd === 'sync_document') return {action:'downloaded', remote_text:'new'}
    if (cmd === 'save_document') {
      assert.equal(args.downloaded,'new')
      return {path:a.path}
    }
  }
  await ctx.syncCurrent()
  assert.deepEqual(calls,['sync_document','apply','save_document','delete_draft'])
}
{
  const {a,ctx} = setup()
  a.dirty = false
  ctx.invoke = async () => { throw Error('权限不足') }
  await ctx.maybeOfferDraft(a)
  const row = ctx.nodes.get('document-read-a')
  assert.match(row.children[0].textContent,/权限不足/)
  ctx.invoke = async () => null
  await row.children[1].onclick()
  assert.ok(!ctx.nodes.has('document-read-a'))
}
// 模拟恢复后进程重启：第二个会话只读到持久层，内存状态不共享。
{
  let disk: string | null = '恢复正文'
  for (const restart of [null, false, true]) {
    const {a,ctx} = setup()
    a.dirty = false
    ctx.invoke = async cmd => {
      if (cmd === 'read_draft') return disk && {path:a.path,text:disk, newer:true, mtime_ms:123}
      if (cmd === 'get_document_text') return '原文'
      if (cmd === 'delete_draft') disk = null
      if (cmd === 'save_document') {
        if (!restart) throw Error('只读')
        return {}
      }
    }
    ctx.applyDocumentText = (tab, text) => {assert.equal(text,'恢复正文'); tab.dirty = true; tab.rev++}
    await ctx.maybeOfferDraft(a)
    ctx.nodes.get('draft-banner').children[2].onclick()
    await ctx.editTail.get(a.id)
    assert.equal(disk,'恢复正文')
    if (restart === null) continue // 恢复后尚未发生任何写入就退出
    assert.equal(await ctx.saveTab(a),restart)
    await ctx.draftTails.get(a.path)
    assert.equal(disk,restart ? null : '恢复正文')
    assert.equal(a.dirty,!restart)
  }
}
{
  const {a,b,ctx} = setup()
  a.path = ''
  let full = false
  ctx.invoke = async cmd => {
    if (cmd === 'write_draft' && full) throw Error('磁盘已满')
    if (cmd === 'get_document_text') return '正文'
  }
  await ctx.writeDraft(a)
  const last = ctx.draftProtectedAt.get(a)
  assert.ok(last)
  full = true
  await Promise.all([ctx.writeDraft(a),ctx.writeDraft(b)])
  assert.equal(ctx.draftProtectedAt.get(a),last)
  const row = ctx.nodes.get('document-draft-a')
  assert.match(row.children[0].textContent,/磁盘已满.*上次成功/)
  full = false
  await row.children[1].onclick()
  assert.ok(!ctx.nodes.has('document-draft-a') && ctx.nodes.has('document-draft-b'))
}
{
  const {a,b,ctx} = setup()
  ctx.during = () => {throw Error('无权限')}
  await ctx.saveTab(a)
  const row = ctx.nodes.get('document-save-a')
  assert.match(row.children[0].textContent,/a.md.*无权限/)
  assert.deepEqual(row.children.slice(1).map(button => button.textContent),['重试','另存为'])
  ctx.curId = b.id
  ctx.during = () => {}
  await row.children[2].onclick()
  assert.equal(a.path,'new.md')
  assert.ok(b.dirty && !ctx.nodes.has('document-save-a'))
}
{
  const {a,ctx,calls} = setup()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const invoke = ctx.invoke
  ctx.invoke = async cmd => {
    if (cmd === 'write_draft') {
      started.resolve()
      await finish.promise
      calls.push('write complete')
    } else return invoke(cmd)
  }
  const writing = ctx.writeDraft(a)
  await started.promise
  const saving = ctx.saveTab(a)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!calls.includes('delete_draft'))
  finish.resolve()
  await Promise.all([writing,saving])
  await ctx.draftTails.get(a.path)
  assert.deepEqual(calls.slice(-2),['write complete','delete_draft'])
  assert.ok(!ctx.draftProtectedAt.has(a))
}
console.log('save-lifecycle ok')

{
  const {a,b,ctx} = setup()
  ctx.during = () => { throw Error('read-only') }
  await ctx.doSaveAs()
  const row = ctx.nodes.get('document-save-a')
  assert.match(row.children[0].textContent, /另存为失败/)
  ctx.curId = b.id
  ctx.during = () => {}
  await row.children[2].onclick()
  assert.ok(!a.dirty && b.dirty && !ctx.nodes.has('document-save-a'))
}
console.log('draft recovery and retries ok')

// 手动保存和关闭窗口相邻时只等待本次写盘。不能重新问一次，也不能提前销毁。
{
  const {a,b,ctx,calls} = setup()
  b.dirty = false
  const writing = Promise.withResolvers<void>()
  ctx.during = () => writing.promise
  let questions = 0
  ctx.askSave = async () => { questions++; return 'cancel' }
  const saved = ctx.saveTab(a,false)
  const close = ctx.onCloseRequested()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(questions,0)
  assert.ok(!calls.includes('close_main_window'))
  writing.resolve()
  assert.equal(await saved,true)
  await close
  assert.equal(calls.filter(c=>c === 'save_document').length,1)
  assert.equal(calls.at(-1),'close_main_window')
}
{
  const {a,ctx,calls} = setup()
  a.path = ''
  ctx.draftKeyFor = tab => tab.path || 'untitled-isolated'
  ctx.during = () => { a.rev++ }
  assert.equal(await ctx.doSaveAs(a),false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.path,'new.md')
  assert.ok(a.dirty)
  assert.ok(calls.indexOf('preserve_draft') < calls.indexOf('write_draft') &&
    calls.indexOf('write_draft') < calls.indexOf('delete_draft'))
  assert.equal(a.protectedRevision,a.rev)
  assert.ok(ctx.draftProtectedAt.has(a))
}

// 人工保存撞上自动保存。不能拒绝这次按键，也不能按点击次数重复写。
for (const scenario of ['new','same','move','error','typing-again']) {
  const {a,ctx}=setup()
  const entered=Promise.withResolvers<void>()
  const release=Promise.withResolvers<void>()
  const recorded: number[]=[]
  ctx.invoke=async (cmd:string)=>{
    if(cmd!=='save_document')return
    recorded.push(a.rev)
    if(recorded.length===1){
      entered.resolve()
      await release.promise
      if(scenario==='error')throw Error('目标文件冲突')
    }else if(scenario==='typing-again')a.rev++
    return {path:'a.md',scrubbed:false}
  }
  const automatic=ctx.saveTab(a,true,undefined,true)
  await entered.promise
  if(scenario!=='same')a.rev++
  const explicit=[ctx.saveTab(a),ctx.saveTab(a),ctx.saveTab(a)]
  if(scenario==='move')a.path='other.md'
  release.resolve()
  const results=await Promise.all([automatic,...explicit])
  const clean=scenario==='same'||scenario==='new'
  assert.deepEqual(recorded,scenario==='new'||scenario==='typing-again'?[1,2]:[1],scenario)
  assert.deepEqual(results,[clean,clean,clean,clean],scenario)
  assert.equal(a.dirty,!clean,scenario)
  assert.equal(a.saving,false)
  assert.equal(a.fileSave,undefined)
}

// 快照触发时已有一笔编辑，队列结束前又有下一笔。不能跳过整个自动保存周期。
{
  const {a,ctx,calls}=setup()
  const first=Promise.withResolvers<void>()
  const next=Promise.withResolvers<void>()
  ctx.editTail.set(a.id,first.promise)
  const saving=ctx.saveTab(a,true,undefined,true)
  a.rev++
  ctx.editTail.set(a.id,next.promise)
  first.resolve()
  assert.equal(await saving,false)
  assert.equal(calls.filter(c=>c==='save_document').length,1)
  assert.equal(a.dirty,true)
  assert.ok(!calls.includes('delete_draft'))
  ctx.editTail.delete(a.id)
  next.resolve()
  assert.equal(await ctx.saveTab(a,true,undefined,true),true)
  assert.equal(a.dirty,false)
}
