import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
import { UploadQueue, testS3Config } from '../src/s3.ts'
import { canApplyDownload } from '../src/save-state.ts'

const cfg = { endpoint: 'https://sign.invalid/', bucket: 'b', region: 'r', public_base: '' }
const signed = { uploadUrl: 'https://put.invalid/x' }
function service(reply, statuses = []) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push(init)
    const status = statuses.shift() ?? 200
    return { ok: status === 200, status, json: async () => reply }
  }
  return { calls, fetch }
}
const send = q => q.enqueue('图 #1?.png', new Uint8Array([7]), 'image/png')

test('配置探测只签名，无法生成公开链接时给出提示', async t => {
  const fake = service(signed)
  t.mock.method(globalThis, 'fetch', fake.fetch)
  await assert.rejects(testS3Config(cfg), /公开/)
  assert.match(await testS3Config({...cfg, public_base:'https://cdn.invalid'}), /正常/)
  assert.deepEqual(fake.calls.map(c => c.method), ['POST','POST'])
})

test('空 bucket 在上传前拦截', async () => {
  const fake = service(signed)
  await assert.rejects(send(new UploadQueue({...cfg,bucket:' '}, () => {}, fake.fetch)), /bucket/)
  assert.equal(fake.calls.length, 0)
})

for (const reply of [signed, {...signed, publicUrl:'javascript:void(0)'}, null]) {
  test('无有效公开链接不 PUT ' + JSON.stringify(reply), async () => {
    const fake = service(reply)
    const q = new UploadQueue(cfg, () => {}, fake.fetch)
    await assert.rejects(send(q), /公开|预签名/)
    assert.equal(fake.calls.length, 1)
    assert.equal(q.snapshot()[0].state, 'error')
  })
}

test('PUT 失败显示状态码，重试重新签名并保留原图，公开路径编码', async () => {
  const fake = service(signed, [200,503,200,200])
  const q = new UploadQueue({...cfg,public_base:'https://cdn.invalid/img/'}, () => {}, fake.fetch)
  await assert.rejects(send(q), /503/)
  const [failed] = q.snapshot()
  assert.match(failed.error, /503/)
  const url = await q.retry(failed.id)
  assert.deepEqual(fake.calls.map(c => c.method), ['POST','PUT','POST','PUT'])
  assert.deepEqual([...fake.calls[3].body], [7])
  assert.equal(url, 'https://cdn.invalid/img/' + encodeURIComponent(JSON.parse(fake.calls[2].body).key))
  assert.deepEqual(q.snapshot(), [])
})

const source = stripTypeScriptTypes([
  functionSource('editor/session','enqueueTabEdit'),
  functionSource('sync/documents','syncCurrent'),
  'let reviewingRoot = false',
  functionSource('sync/documents','syncRoot'),
].join('\n'))
function session() {
  const tab = { id:'a', path:'mock.md', rev:1, dirty:false }
  const events = []
  const ctx = {
    tabs:[tab], cur:() => tab, canApplyDownload, editTail:new Map(), editInflight:0, editorState:{},
    renderStats: msg => events.push(msg), reportFailure: assert.fail,
    invoke: async () => ({action:'downloaded', remote_text:'mock', message:'完成'}),
    applyDocumentText: async () => { events.push('apply') },
    saveTab: async () => { events.push('save'); return true },
  }
  runInNewContext(source, ctx)
  return {ctx, tab, events}
}

test('有输入待处理时说明未同步', async () => {
  const {ctx, tab, events} = session()
  ctx.editTail.set(tab.id, Promise.resolve())
  await ctx.syncCurrent()
  assert.match(events.join(''), /输入|编辑/)
})

test('下载后到队列执行前文档变化，禁止覆盖和保存', async () => {
  const {ctx, tab, events} = session()
  runInNewContext("invoke = async () => ({action:'downloaded', remote_text:'mock', message:'完成'})", ctx)
  const sync = ctx.syncCurrent()
  queueMicrotask(() => { tab.rev++; tab.dirty = true })
  await sync
  assert.deepEqual(events.slice(1), ['同步期间文档已变化，已保留本地内容，请重新同步'])
})

test('未发生冲突时下载并保存', async () => {
  const {ctx, events} = session()
  await ctx.syncCurrent()
  assert.deepEqual(events.slice(1), ['apply','save','完成'])
})

test('目录计划变化后重新审核，取消后不执行新删除', async () => {
  const {ctx, events} = session()
  const requests = []
  ctx.invoke = async (cmd, args) => {
    requests.push([cmd,args.confirmedPlan,args.allowDelete])
    return {pending_plan:'plan'+requests.length, pending_deletes:requests.length-1}
  }
  ctx.reviewSync = async (_, changed) => !changed
  await ctx.syncRoot()
  assert.deepEqual(requests, [['sync_root',null,false],['sync_root','plan1',false]])
  assert.match(events.at(-1), /已停止/)
})

test('读取本地快照期间有新输入，不提交远端替换', async () => {
  const {ctx, tab, events} = session()
  runInNewContext(stripTypeScriptTypes(functionSource('documents/history','applyDocumentText')), ctx)
  ctx.invoke = async cmd => {
    if (cmd === 'sync_document') return {action:'downloaded', remote_text:'mock'}
    if (cmd === 'get_document_text') {
      ctx.editTail.set(tab.id, Promise.resolve())
      return 'local'
    }
    events.push(cmd)
  }
  ctx.reportFailure = msg => events.push(msg)
  await ctx.syncCurrent()
  assert.ok(!events.includes('edit') && !events.includes('save'))
  assert.match(events.at(-1), /重新同步/)
})
