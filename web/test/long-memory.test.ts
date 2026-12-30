import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { inflateSource } from '../src/editor/source-inflate.ts'
import { LayoutBuffers } from '../src/layout-buffers.ts'

test('连续段落插入、撤销和扩容保留真实高度、测量标志及前缀', () => {
  let n = 67206
  let a = new LayoutBuffers(n)
  const check = Array.from({ length: n }, (_, i) => i + 0.25)
  a.heights.set(check)
  for (let i = 0; i < n; i++) { a.measured[i] = i % 2; a.offsets[i] = i * 20.5 }
  const measured = [...a.measured.slice(0,n)]
  const first = a.heights.buffer
  for (let step = 0; step < 120; step++) {
    const at = [0, 19, 23100, n - 1, n][step % 5]
    const remove = at === n ? 0 : step % 2
    const add = step === 95 ? 1700 : 1 - remove
    a = a.splice(n, at, remove, add)
    if (step < 95) assert.equal(a.heights.buffer,first)
    if (step === 95) assert.notEqual(a.heights.buffer,first)
    assert.equal(a.offsets[at], at * 20.5)
    n += add - remove
    a.heights.fill(31.5, at, at + add)
    check.splice(at,remove,...Array(add).fill(31.5))
    measured.splice(at,remove,...Array(add).fill(0))
    for (let i = at; i <= n; i++) a.offsets[i] = i * 20.5
    assert.deepEqual(a.heights.slice(0,n),Float64Array.from(check))
    assert.deepEqual(a.measured.slice(0,n),Uint8Array.from(measured))
  }
})
test('按实际字节数解压，保留 BOM、跨块多字节、混合换行，截断与错误长度均拒绝', async () => {
  for (const sample of ['', '\ufeff甲😀乙\r\n', '跨页😀\r\n\n'.repeat(860000)]) {
    const original = Buffer.from(sample)
    const packed = Uint8Array.from(gzipSync(original))
    const decoded = await inflateSource(packed.buffer)
    assert.equal(Buffer.compare(Buffer.from(decoded),original),0)
    if (sample) {
      await assert.rejects(inflateSource(packed.slice(0,-7).buffer))
      packed[packed.length-4] ^= 1
      await assert.rejects(inflateSource(packed.buffer))
    }
  }
})

import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
import { burstMode, isNoopEdit } from '../src/edit-burst.ts'
import { safeSuffixLength } from '../src/editing.ts'

test('大稿全选不读全文，退格和首笔替换都覆盖精确范围，连续输入改用新基线', async()=>{
  for (const input of ['', '换😀']) {
    const t={id:'x',rev:10,byteLen:10_000_000,fullRaw:'',wholeExtent:undefined}
    const calls:any[]=[]
    const ctx:any={editorState:{viewMode:'wysiwyg'},proxy:{ime:{},ta:{focus(){}},selectDocument(){}},
      clearSpan(){},applyFocusMark(){},drawCaret(){},renderStats(){},cur:()=>t,tid:()=>t.id,
      tabs:[t],editTail:new Map(),docState:{curId:t.id},safeSuffixLength,burstMode,isNoopEdit,
      takeMergeSeed:()=>false,srcModeOn:false,mergeOpenTabs:new Set(),performance,showDiag:false,
      eolOf:()=>'\n',editTimings:[],noteLatency(){},refreshSlashMenu(){},refreshWikilinkMenu(){},applyEdit(){},readSourceText(){throw Error('取了全文')},
      invoke:async(cmd:string,arg:any)=>{
        if(cmd==='document_extent')return 5_108_937
        assert.equal(cmd,'edit');calls.push(arg);return {}
      },
    }
    const parts=['normalizeSource','diff','snapPair','unitWidth','normToRaw','rawToNorm'].map(n=>functionSource('proxy',n))
    parts.push(functionSource('editor/select-all','selectAll'),functionSource('editor/typing','commitInput'))
    runInNewContext(stripTypeScriptTypes(parts.join('\n')),ctx)
    await ctx.selectAll()
    assert.equal(t.wholeExtent,5_108_937)
    assert.equal(t.fullRaw,'')
    const run={start:0,raw:'',wholeExtent:t.wholeExtent}
    await ctx.commitInput('x',-1,true,input,0,'input',run,input.length)
    assert.deepEqual({...calls[0]},{tab:'x',start:0,end:5_108_937,text:input,merge:false,mergeSeed:false})
    await ctx.commitInput('x',-1,true,input+'尾',0,'input',run,input.length+1)
    assert.equal(calls[1].start,input.length)
    assert.equal(calls[1].end,input.length)
    assert.equal(calls[1].text,'尾')
    assert.equal(t.fullRaw,input+'尾')
  }
})

import { SourceRevision } from '../src/editor/source-revision.ts'
test('快速切稿时大稿解码串行，前一笔失败不能阻断下一笔',async()=>{
  const s=new SourceRevision()
  const gate=Promise.withResolvers<string>()
  const queue:string[]=[]
  const a=s.read({id:'a',rev:1,byteLen:1e7} as any,()=>{queue.push('a');return gate.promise})
  s.clear()
  const b=s.read({id:'b',rev:2,byteLen:1e7} as any,async()=>{queue.push('b');return '乙'})
  assert.deepEqual(queue,['a'])
  gate.reject(new Error('读取失败'))
  await assert.rejects(a)
  assert.equal(await b,'乙')
  assert.deepEqual(queue,['a','b'])
  s.clear()
})

import { independentFragment } from '../src/editor/source-window.ts'
test('源码页独立复制保持 UTF-16 索引，跨缓冲边界的代理对、空片段和未完成输入不变', () => {
  const text = '头' + '甲'.repeat(4095) + '😀' + '\ufeff乙\r\n\ud800'.repeat(4000) + '末'
  for(const [a,b] of [[1,text.length-1],[0,0],[4096,4097],[4096,4098],[0,text.length],[11,9999]]) {
    assert.equal(independentFragment(text,a,b),text.slice(a,b))
  }
})

import { ViewportCache } from '../src/viewport-cache.ts'
test('视口短时复用按稿件、修订与块对象隔离，不保留第三份或超限数据',()=>{
  const cache=new ViewportCache()
  const t=()=>({rev:1,path:'a.md',blocks:[{},{}],closing:false})
  const a=t(),b=t(),c=t()
  cache.set(a,0,[['a','甲'],['b','乙']])
  assert.deepEqual(cache.get(a,0,2),[['a','甲'],['b','乙']])
  assert.equal(cache.get(b,0,1),undefined)
  a.blocks[1]={}
  assert.equal(cache.get(a,0,2),undefined)
  a.rev++
  assert.equal(cache.get(a,0,1),undefined)
  cache.set(a,0,[['a','甲']])
  cache.set(b,0,[['b','乙']])
  cache.set(c,0,[['c','丙']])
  assert.equal(cache.get(a,0,1),undefined)
  c.closing=true
  assert.equal(cache.get(c,0,1),undefined)
  b.path='b.md'
  assert.equal(cache.get(b,0,1),undefined)
  cache.set(b,0,[['x'.repeat(4097),'大']])
  assert.equal(cache.get(b,0,1),undefined)
  cache.clear()
})
