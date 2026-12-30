import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
import { Virtualizer } from '../src/virtual.ts'

const image = name => '<p><img src="' + name + '.png" width="180"></p>'
const flush = () => new Promise(resolve => setImmediate(resolve))
const rows = ['上文', image('a'), '表格', '下文']
const meta = html => html.map((s, i) => ({
  kind: 0, chars: s.length, lines: 1, u16_start: i * 40, start_line: i * 2 + 1,
  has_media: s.includes('<img'), media_width: s.includes('<img') ? 180 : 0,
}))

// 模拟 WebKit 先量到一行，blob 解码后才有真实高度。重写 HTML 会丢失旧节点。
class Block {
  dataset = {}
  style = {}
  scrollTop = 0
  clientHeight = 620
  clientWidth = 760
  classList = { contains: () => false }
  addEventListener() {}
  appendChild(el) { el.isConnected = true }
  remove() { this.isConnected = false }
  contains(img) { return img === this.img }
  getBoundingClientRect() { return { top: 0, bottom: 20, width: 160 } }
  get offsetHeight() { return this.img?.naturalWidth ? 110 : 20 }
  querySelector(q) { return q === 'img' ? this.img : null }
  querySelectorAll(q) {
    return (q === 'img[src]' && this.img?.src || q === 'img[data-blob]' && this.img?.dataset.blob) ? [this.img] : []
  }
  get innerHTML() { return this.img ? '<img src="' + this.img.src + '" data-rel="enhanced">' : this.raw }
  set innerHTML(raw) {
    this.raw = raw
    const src = /<img src="([^"]+)"/.exec(raw)?.[1]
    const el = this
    this.img = src ? {
      src, dataset: {}, naturalWidth: 0, ready: Promise.withResolvers(),
      get isConnected() { return el.isConnected && el.img === this },
      closest: () => el, getAttribute(k) { return this[k] },
      hasAttribute(k) { return k in this }, removeAttribute(k) { delete this[k] },
      addEventListener(k, fn) { this[k] = fn }, decode() { return this.ready.promise },
    } : null
  }
}

async function fixture(t) {
  globalThis.window = new Block()
  globalThis.document = { body: new Block(), createElement: () => new Block() }
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
  globalThis.requestAnimationFrame = () => 1
  const revoked = []
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url))
  const state = { path: 'one.md', rows, urls: 0, paints: 0, activeBlock: 3 }
  const ctx = {
    tid: () => 'tab', cur: () => state, docState: { curId: 'tab' }, editorState: state,
    URL: { createObjectURL: () => 'blob:' + ++state.urls, revokeObjectURL: URL.revokeObjectURL },
    invoke: async () => [1, 2], Blob, imgBytes: new Map(),
    scheduleDrawCaret: () => state.paints++,
    markImageFail: () => assert.fail('意外破图'),
  }
  runInNewContext(stripTypeScriptTypes(['assetImage', 'remoteImage', 'resolveLocalImages']
    .map(name => functionSource('editor/media', name)).join('\n')), ctx)
  const v = state.v = new Virtualizer(new Block(), new Block(), new Block(),
    async (from, n) => state.rows.slice(from, from + n), ctx.resolveLocalImages,
    undefined, undefined, () => state.path)
  v.setBlocks(meta(rows))
  await v.whenSettled()
  await flush()
  const block = v.nodeAt(1)
  const img = block.img
  assert.equal(img.src, 'blob:1')
  return { v, state, block, img, revoked }
}

test('相邻输入、定义刷新和同篇全量重排保留已解码节点和后文位置', async t => {
  const { v, state, block, img, revoked } = await fixture(t)
  img.naturalWidth = 180
  img.ready.resolve()
  await img.ready.promise
  assert.ok(state.paints > 0)
  assert.equal(v.nodeAt(2).style.top, '130px')
  for (const content of ['7', '78', '789']) {
    state.rows = [rows[0], rows[1], content, rows[3]]
    v.spliceBlocks(1, 2, meta(state.rows).slice(1, 3))
    v.patchBlocks(1, state.rows.slice(1, 3))
    assert.equal(v.nodeAt(1).img, img)
    assert.equal(v.nodeAt(2).style.top, '130px')
  }
  await v.refreshMounted()
  v.setBlocks(meta(state.rows), true)
  assert.ok(img.isConnected)
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1), block)
  assert.equal(block.img, img)
  assert.equal(img.dataset.rel, 'a.png')
  assert.equal(state.urls, 1)
  assert.deepEqual(revoked, [])
  assert.equal(v.nodeAt(2).style.top, '130px')
})

test('拆段后使用新索引重测，重复图片逐一复用，移除时回收', async t => {
  const { v, state, img, revoked } = await fixture(t)
  state.rows = ['上文', '新增', image('a'), image('a'), '表格', '下文']
  v.spliceBlocks(1, 1, meta(state.rows).slice(1, 4))
  v.patchBlocks(1, state.rows.slice(1, 4))
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(2).img, img)
  assert.notEqual(v.nodeAt(3).img, img)
  img.naturalWidth = 180
  img.load()
  assert.equal(v.nodeAt(3).style.top, '150px')
  state.rows = rows
  v.setBlocks(meta(rows), true)
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1).img, img)
  assert.deepEqual(revoked, ['blob:2'])
  v.setBlocks([], true)
  assert.deepEqual(revoked, ['blob:2', 'blob:1'])
})

test('同宽换图、切路径、切文档和旧解码回调不能沿用原资源', async t => {
  const { v, state, img, revoked } = await fixture(t)
  state.rows = ['上文', image('b'), '表格', '下文']
  v.patchBlocks(1, [image('b')])
  await flush()
  assert.equal(v.nodeAt(1).img.dataset.rel, 'b.png')
  assert.notEqual(v.nodeAt(1).img, img)
  img.naturalWidth = 180
  img.ready.resolve()
  await img.ready.promise
  assert.equal(state.paints, 0)
  state.path = 'other/doc.md'
  v.setBlocks(meta(state.rows), true)
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1).img.src, 'blob:3')
  v.setBlocks(meta(state.rows))
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1).img.src, 'blob:4')
  state.rows = rows
  v.setBlocks(meta(rows), true)
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1).img.dataset.rel, 'a.png')
  assert.deepEqual(revoked, ['blob:1', 'blob:2', 'blob:3', 'blob:4'])
})

test('全量重排交叠，旧请求晚到不覆盖新图片，未认领的地址只释放一次', async t => {
  const { v, state, revoked } = await fixture(t)
  const old = Promise.withResolvers()
  const fetch = v.fetchBlocks
  v.fetchBlocks = () => old.promise
  v.setBlocks(meta(rows), true)
  v.fetchBlocks = fetch
  state.rows = ['上文', image('b'), '表格', '下文']
  v.setBlocks(meta(state.rows), true)
  await v.whenSettled()
  await flush()
  old.resolve(rows)
  await flush()
  assert.equal(v.nodeAt(1).img.dataset.rel, 'b.png')
  assert.deepEqual(revoked, ['blob:1'])
  const refresh = v.refreshMounted()
  v.spliceBlocks(1, 1, [meta(rows)[1]])
  v.patchBlocks(1, [image('a')])
  await refresh
  await flush()
  assert.equal(v.nodeAt(1).img.dataset.rel, 'a.png')
  assert.deepEqual(revoked, ['blob:1', 'blob:2'])
})

test('长文只挂载视口附近的图片，滚出视口释放 URL，滚回重建', async t => {
  const { v, state, img, revoked } = await fixture(t)
  state.rows = [...rows, ...Array(12000).fill('正文')]
  v.setBlocks(meta(state.rows), true)
  await v.whenSettled()
  assert.equal(v.nodeAt(1).img, img)
  assert.ok(v.mountedCount() < 200)
  v.scroller.scrollTop = 8000
  v.update()
  await v.whenSettled()
  assert.equal(img.isConnected, false)
  assert.deepEqual(revoked, ['blob:1'])
  v.scroller.scrollTop = 0
  v.update()
  await v.whenSettled()
  await flush()
  assert.notEqual(v.nodeAt(1).img, img)
  assert.equal(v.nodeAt(1).img.src, 'blob:2')
})

test('拆并窗口同宽换图，补丁落地立即移除旧图，不等待取块', async t => {
  const { v, state, img, revoked } = await fixture(t)
  state.rows = ['上文', image('b'), '新增', '表格', '下文']
  v.spliceBlocks(1, 1, meta(state.rows).slice(1, 3))
  v.patchBlocks(1, state.rows.slice(1, 3))
  assert.equal(img.isConnected, false)
  assert.deepEqual(revoked, ['blob:1'])
  await v.whenSettled()
  await flush()
  assert.equal(v.nodeAt(1).img.dataset.rel, 'b.png')
  assert.equal(state.urls, 2)
})

test('一帧多个图片同时变高只做一次锚点校正，切稿后不再量旧元素', async t => {
  const { v, block, img } = await fixture(t)
  const second = v.nodeAt(2)
  let calls = 0
  const original = v.applyMeasured.bind(v)
  v.applyMeasured = (...args) => { calls++; return original(...args) }
  img.naturalWidth = 180
  Object.defineProperty(second, 'offsetHeight', { value: 75 })
  assert.equal(v.remeasureMounted(new Set([block, second])), 1)
  assert.equal(calls, 1)
  assert.equal(v.nodeAt(3).style.top, '205px')
  assert.equal(v.remeasureMounted([block, second]), undefined)
  assert.equal(calls, 1)
  v.setBlocks([])
  assert.equal(v.remeasureMounted([block, second]), undefined)
  assert.equal(calls, 1)
})

test('图片被等长替换时同时提供旧图与磁盘图，禁止静默导出和覆盖原预览', async () => {
  const key = ['tab', 'one.md', 'a.png'].join('\0')
  const old = new Uint8Array([1, 2, 3])
  const ctx = {
    tid: () => 'tab', cur: () => ({path:'one.md'}), docState: {curId:'tab'},
    Blob, imgBytes:new Map([[key, old]]), invoke:async () => [1, 2, 4],
  }
  runInNewContext(stripTypeScriptTypes(['assetImage','remoteImage','resolveLocalImages']
    .map(n => functionSource('editor/media', n)).join('\n')), ctx)
  const block = new Block()
  block.isConnected = true
  block.classList = { contains: name => name === 'md-export-stage' }
  block.innerHTML = image('a')
  let pair
  await assert.rejects(ctx.resolveLocalImages(block, undefined, images => {pair=images}), /预览不同/)
  assert.deepEqual([...new Uint8Array(await pair[0].arrayBuffer())], [1,2,3])
  assert.deepEqual([...new Uint8Array(await pair[1].arrayBuffer())], [1,2,4])
  assert.equal(ctx.imgBytes.get(key), old)
  assert.equal(block.img.src, undefined)
})

test('同名破图按正文顺序重新定位，跳过引用式图片', () => {
  const first = {dataset:{rel:'a.png'}}
  const reference = {dataset:{rel:'a.png'}}
  const last = {dataset:{rel:'a.png'},closest:()=>({querySelectorAll:q=>{
    assert.match(q,/img-fail/)
    return [first,reference,last]
  }})}
  const ctx={references:new WeakMap([[reference,{start:12,token:'![图][a]'}]]),imageKey:s=>s}
  runInNewContext(stripTypeScriptTypes(functionSource('editor/images','imageOccurrence')),ctx)
  assert.equal(ctx.imageOccurrence(last,'a.png'),1)
  assert.equal(ctx.imageOccurrence(reference,'a.png').start,12)
})

test('图片替换在选文件期间发生编辑、另存、切走切回时均不写入旧位置', () => {
  for (const key of ['rev','path','visit','pending']) {
    const owner={rev:1,path:'one.md'}
    const input={click(){},files:[{arrayBuffer:()=>assert.fail('不应开始读取')} ]}
    const ctx={readOnly:false,cur:()=>owner,tid:()=> 'tab',editTail:new Map(),editorState:{historyVisit:{}},
      document:{createElement:()=>input},renderStats:()=>{}}
    runInNewContext(stripTypeScriptTypes(functionSource('editor/images','replaceImageFile')),ctx)
    ctx.replaceImageFile(1,'a.png',0)
    if (key==='rev') owner.rev++
    if (key==='path') owner.path='elsewhere.md'
    if (key==='visit') ctx.editorState.historyVisit={}
    if (key==='pending') ctx.editTail.set('tab',Promise.resolve())
    input.onchange()
  }
})
