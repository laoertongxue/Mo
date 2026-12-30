import assert from 'node:assert/strict'
import {stripTypeScriptTypes} from 'node:module'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {functionSource} from './sources.ts'

function checkpointFixture() {
  const t={id:'a',rev:1,dirty:true,protectedRevision:0}
  let next=1,now=1
  const timers=new Map<number,{at:number,run:()=>void}>()
  const calls:number[]=[]
  const writes:Array<ReturnType<typeof Promise.withResolvers<void>>>=[]
  const ctx:any={
    checkpoints:new WeakMap(),tabs:[t],docState:{curId:'a'},proxy:{ime:{isComposing:false}},editorState:{},
    performance:{now:()=>now},
    clearTimeout:(id:number)=>timers.delete(id),
    window:{setTimeout:(run:()=>void,delay:number)=>{const id=next++;timers.set(id,{at:now+delay,run});return id}},
    writeDraft: async ()=>{
      const rev=t.rev, gate=Promise.withResolvers<void>()
      calls.push(rev)
      writes.push(gate)
      await gate.promise
      t.protectedRevision=rev
    },
  }
  const body=['stateFor','protect','checkpoint','writeDrafts'].map(name=>functionSource('documents/drafts',name)).join('\n')
  runInNewContext(stripTypeScriptTypes(body),ctx)
  const tick=async(ms:number)=>{
    now+=ms
    for(const [id,task]of timers)if(task.at<=now){timers.delete(id);task.run()}
    await new Promise(resolve=>setImmediate(resolve))
  }
  return {t,ctx,calls,writes,tick}
}

test('慢盘连续编辑只保留正在写和最新一版，周期保护不重复堆积',async()=>{
  const {t,ctx,calls,writes,tick}=checkpointFixture()
  ctx.checkpoint(t)
  await tick(0)
  for(let i=0;i<125;i++){
    t.rev++
    ctx.checkpoint(t)
    await tick(17)
    if(i%20===0)void ctx.writeDrafts()
  }
  assert.deepEqual(calls,[1])
  writes[0].resolve()
  await tick(0)
  assert.deepEqual(calls,[1,126])
  writes[1].resolve()
  await tick(300)
  assert.equal(t.protectedRevision,126)
  assert.equal(writes.length,2)
})

test('组字、换标签、关闭和落盘不让旧定时器覆盖新状态',async()=>{
  const {t,ctx,calls,writes,tick}=checkpointFixture()
  ctx.proxy.ime.isComposing=true
  ctx.checkpoint(t);await tick(20)
  assert.equal(writes.length,0)
  ctx.proxy.ime.isComposing=false
  await tick(120)
  assert.deepEqual(calls,[1])
  t.rev++;ctx.checkpoint(t)
  await tick(300)
  t.dirty=false
  writes[0].resolve()
  await tick(300)
  assert.deepEqual(calls,[1])
  t.rev++;t.dirty=true;ctx.checkpoint(t)
  ctx.tabs.length=0
  await tick(300)
  assert.deepEqual(calls,[1])
})

test('长稿窄滚动条与正文双向同步，保留内层滚动和字号快捷键，短稿还原',()=>{
  class Surface {
    tagName='DIV'
    style:Record<string,string>={}
    handlers:Record<string,(e?:any)=>void>={}
    children:Surface[]=[]
    scrollTop=0
    scrollHeight=82000
    clientHeight=800
    offsetHeight=82000
    enabled=false
    parentElement?:Surface
    append(node:Surface){this.children.push(node);node.parentElement=this}
    prepend(node:Surface){this.append(node)}
    addEventListener(name:string,fn:(e:any)=>void){this.handlers[name]=fn}
    setAttribute(){}
    toggleAttribute(_:string,on:boolean){this.enabled=on}
  }
  let layout=()=>{}
  const frames: Array<() => void> = []
  const ctx={
    requestAnimationFrame:(cb:()=>void)=>frames.push(cb),
    document:{createElement:()=>new Surface(),documentElement:{classList:{contains:()=>true}}},
    ResizeObserver:class{constructor(fn:()=>void){layout=fn}observe(){}},
    getComputedStyle:()=>({overflowY:'auto'}),
  }
  const install=runInNewContext(stripTypeScriptTypes(functionSource('long-scroll','installLongScroll'))+'\ninstallLongScroll',ctx)
  const scroller=new Surface(),spacer=new Surface()
  install(scroller,spacer)
  const bar=scroller.children[0].children[0]
  assert.ok(scroller.enabled)
  scroller.scrollTop=3753
  scroller.handlers.scroll()
  assert.equal(bar.scrollTop,3753)
  bar.scrollTop=8321
  bar.handlers.scroll()
  assert.equal(scroller.scrollTop,8321)
  const wheel=(deltaY:number,target=scroller,extras={})=>{
    let stopped=false
    scroller.handlers.wheel({target,deltaY,deltaX:0,cancelable:true,preventDefault:()=>{stopped=true},...extras})
    return stopped
  }
  assert.equal(wheel(20,scroller,{metaKey:true}),false)
  assert.equal(wheel(20,scroller,{ctrlKey:true}),false)
  assert.equal(wheel(20,bar),false)
  const inner=new Surface()
  inner.parentElement=scroller
  assert.equal(wheel(20,inner),false)
  inner.scrollTop=81200
  assert.equal(wheel(20,inner),true)
  for(let i=0;i<4;i++)wheel(.25)
  assert.equal(scroller.scrollTop,8342)
  spacer.offsetHeight=1000
  layout()
  layout()
  assert.equal(scroller.enabled,true)
  assert.equal(frames.length,1)
  frames.shift()!()
  assert.equal(scroller.enabled,false)
  assert.equal(wheel(10),false)
})

test('切稿释放全文副本，跨段全选和未提交的差分保留基线', async () => {
  const background={id:'a',whole:false,fullRaw:'草稿一'}
  const current={id:'b',whole:false,fullRaw:'草稿二'}
  const ctx:any={cur:()=>current,editorState:{wholeDoc:false},editTail:new Map(),srcModeOn:true}
  runInNewContext(stripTypeScriptTypes(functionSource('editor/source','releaseSourceCopy')),ctx)
  ctx.releaseSourceCopy(current)
  assert.equal(current.fullRaw,'草稿二')
  background.whole=true
  ctx.releaseSourceCopy(background)
  assert.equal(background.fullRaw,'草稿一')
  background.whole=false
  const pending=Promise.withResolvers<void>()
  ctx.editTail.set('a',pending.promise)
  ctx.releaseSourceCopy(background)
  assert.equal(background.fullRaw,'草稿一')
  ctx.editTail.delete('a')
  pending.resolve()
  await pending.promise
  assert.equal(background.fullRaw,'')
  ctx.srcModeOn=false
  ctx.editorState.wholeDoc=true
  ctx.releaseSourceCopy(current)
  assert.equal(current.fullRaw,'草稿二')
  ctx.editorState.wholeDoc=false
  ctx.releaseSourceCopy(current)
  assert.equal(current.fullRaw,'')
})

test('窗口遮挡时仅保留一次光标绘制及最后的跟随动作，切走取消旧文稿任务',()=>{
  let id=0
  const pending=new Map<number,()=>void>(), trace:string[]=[]
  const context:any={
    requestAnimationFrame:(cb:()=>void)=>{pending.set(++id,cb);return id},
    cancelAnimationFrame:(key:number)=>pending.delete(key),
    drawCaret:()=>trace.push('draw'),
  }
  const body=['scheduleDrawCaret','cancelCaretFrame'].map(n=>functionSource('editor/overlay',n)).join('\n')
  runInNewContext(stripTypeScriptTypes('let caretRaf=0, afterCaret;\n'+body),context)
  for(let n=0;n<1200;n++)context.scheduleDrawCaret(()=>trace.push('follow '+n))
  context.scheduleDrawCaret()
  assert.equal(pending.size,1)
  const paint=pending.get(id)!
  pending.clear()
  paint()
  assert.deepEqual(trace,['draw','follow 1199'])
  context.scheduleDrawCaret(()=>trace.push('old'))
  context.cancelCaretFrame()
  assert.equal(pending.size,0)
  context.scheduleDrawCaret()
  pending.get(id)!()
  assert.deepEqual(trace,['draw','follow 1199','draw'])
})

import { SourceLines } from '../src/editor/source-window.ts'
import { safeSuffixLength } from '../src/editing.ts'
const diffContext:any={safeSuffixLength}
runInNewContext(stripTypeScriptTypes(['diff','snapPair'].map(n=>functionSource('proxy',n)).join('\n')),diffContext)
const diff=(a:string,b:string,n:number)=>structuredClone(diffContext.diff(a,b,n))

test('长源码按行分窗，空行、代理对、文末空行及跨页选区都可无损还原',()=>{
  const doc = ('甲😀e\u0301\n\n第二段\n'.repeat(3000))
  const index = new SourceLines(doc)
  assert.equal(index.starts.length, 9001)
  for (const row of [0,1,2,127,128,129,503,4401,8871,8999,9000]) {
    const page = index.around(row, doc)
    const part = doc.slice(page.from, page.to)
    assert.equal(part.split('\n').length,page.until-page.first)
    assert.ok(page.until-page.first<=320)
    const at = index.starts[row]
    assert.equal(index.line(at),row)
    assert.ok(at>=page.from&&at<=page.to)
    const typed = doc.slice(0,page.from)+part.slice(0,at-page.from)+'测😀'+part.slice(at-page.from)+doc.slice(page.to)
    assert.equal(typed,doc.slice(0,at)+'测😀'+doc.slice(at))
    assert.deepEqual(diff(doc,typed,at+3),{start:at,end:at,text:'测😀'})
  }
  const multi=index.around(1200,doc,7800)
  assert.ok(multi.from < index.starts[1200] && multi.to > index.starts[7800])
})

test('大文末尾替换 emoji 时差分不能劈开代理对，也不能混淆相邻相同字符',()=>{
  const start='汉字'.repeat(600000)
  assert.deepEqual(diff(start+'😀尾',start+'😁尾',start.length+2),{start:start.length,end:start.length+2,text:'😁'})
  assert.deepEqual(diff(start+'。。。',start+'。。',start.length),{start:start.length,end:start.length+1,text:''})
})

test('只在历史动作、修订号和 Rust 还原的源码段均一致时做局部撤销与重做',()=>{
  const ctx:any={}
  runInNewContext(stripTypeScriptTypes(functionSource('editor/source','replaySourceChange')),ctx)
  const change={rev:8,action:'undo',at:4,remove:'新😀',insert:'老'}
  const tab={rev:9,fullRaw:'甲\r\n首新😀段\r\n乙',sourceChange:change}
  const out={caret_block_u16:3,caret_u16:2,caret_source:'首老段',u16_delta:-2}
  for(const patch of [{line_delta:1},{full:true},{u16_delta:-1},{caret_source:'首老错'},{caret_u16:1},{caret_block_u16:4},{restored_selection:{}}]) {
    const copy={...tab}
    assert.equal(ctx.replaySourceChange(copy,{...out,...patch},'undo'),undefined)
    assert.equal(copy.sourceChange,undefined)
  }
  assert.equal(ctx.replaySourceChange({...tab,rev:10},out,'undo'),undefined)
  assert.equal(ctx.replaySourceChange({...tab},out,'redo'),undefined)
  const result=ctx.replaySourceChange(tab,out,'undo')
  assert.equal(result,'甲\r\n首老段\r\n乙')
  const redo={caret_block_u16:3,caret_u16:4,caret_source:'首新😀段',u16_delta:2}
  assert.equal(ctx.replaySourceChange({...tab,fullRaw:result,rev:10},redo,'redo'),tab.fullRaw)
})

test('源码传输按文稿大小协商压缩，兼容二进制与原始响应并拒绝残缺数据',async()=>{
  const raw='\ufeff墨😀\r\n\u200b\n'.repeat(80000)
  const {gzipSync}=await import('node:zlib')
  const bytes=gzipSync(raw)
  const t={id:'a',byteLen:2**21}
  const ctx:any={tabs:[t],Blob,DecompressionStream,Response,TextDecoder,Uint8Array}
  runInNewContext(stripTypeScriptTypes(['readSourceText','loadSourceBytes'].map(n=>functionSource('editor/source',n)).join('\n')),ctx)
  for(const answer of [Uint8Array.from(bytes).buffer,[...bytes],raw]) {
    ctx.invoke=async(cmd:string,args:{gzip:boolean,tab:string})=>{
      assert.equal(cmd,'get_document_text')
      assert.equal(args.gzip,true)
      assert.equal(args.tab,'a')
      return answer
    }
    assert.equal(await ctx.readSourceText('a'),raw)
  }
  ctx.invoke=async()=>bytes.subarray(0,50)
  await assert.rejects(ctx.readSourceText('a'))
  t.byteLen=256
  ctx.invoke=async(_cmd:string,args:{gzip:boolean})=>{assert.equal(args.gzip,false);return '小稿'}
  assert.equal(await ctx.readSourceText('a'),'小稿')
})

test('长稿分窗编辑连续加减行时只更新本页行号，前后两部分保持原文', () => {
  let text = '墨😀\n\n'.repeat(30000)
  const index = new SourceLines(text)
  for (let i = 0; i < 60; i++) {
    const row = [0, 31, 520, index.starts.length - 2, 27581][i % 5]
    const page = index.around(row, text)
    const chunk = text.slice(page.from, page.to)
    const value = i % 2 ? '首\n行😀\n' + chunk : chunk.replace(/\n\n/g, '\n')
    text = text.slice(0, page.from) + value + text.slice(page.to)
    index.replacePage(page, value)
    assert.equal(text.slice(page.from,page.to),value)
    assert.deepEqual(index.starts,new SourceLines(text).starts)
  }
})

test('全选长稿的代理框只承接替换，普通段落仍交给原生选区', () => {
  const raw = functionSource('editor/select-all', 'selectAll')
  assert.match(raw,/rev !== owner.rev/)
  assert.match(raw,/proxy.selectDocument\(editorState.activeNorm\)/)
})

import { SourceRevision } from '../src/editor/source-revision.ts'
test('短时源码读复用只限同一标签同一已保存修订，切稿、落盘、编辑或失败立即失效',async()=>{
  const cache=new SourceRevision()
  const t:any={id:'a',byteLen:10000000,savedAt:100,rev:1,dirty:false}
  let calls=0
  const load=async()=>String(++calls)
  const first=cache.read(t,load)
  assert.equal(cache.read(t,load),first)
  assert.equal(await first,'1')
  assert.equal(await cache.read(t,load),'1')
  t.savedAt++
  assert.equal(await cache.read(t,load),'2')
  t.rev++
  assert.equal(await cache.read(t,load),'3')
  t.dirty=true
  assert.equal(await cache.read(t,load),'4')
  assert.equal(await cache.read(t,load),'5')
  t.dirty=false
  assert.equal(await cache.read(t,load),'6')
  assert.equal(await cache.read({...t},load),'7')
  cache.clear()
  await assert.rejects(cache.read(t,async()=>{throw Error('failed')}))
  assert.equal(await cache.read(t,load),'8')
  cache.clear()
})

test('高密度长稿每次只排视口附近的行，末页与超高窗口覆盖真实可见区', () => {
  const text = ('中文测试😀'.repeat(42)+'\n').repeat(9000)
  const index = new SourceLines(text)
  for (const rows of [18,40,90]) for (const row of [0,185,3600,8999]) {
    const page = index.around(row,text,row,rows)
    assert.ok(page.first<=row)
    assert.ok(page.until>=Math.min(row+rows,index.starts.length))
    assert.ok(page.until-page.first<=rows+2*Math.max(12,Math.ceil(rows/2)))
    assert.ok(text.slice(page.from,page.to).length<60000)
  }
})
