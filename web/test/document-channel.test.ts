import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DocumentChannel } from '../src/editor/document-channel.ts'

test('注册成功后局部请求复用通道，文件和整篇恢复操作继续由 Tauri 授权', async () => {
  let key = ''
  const calls: string[] = []
  const channel = new DocumentChannel(async (action, args) => {
    if (action === 'connect_document_channel') key = (args as {key:string}).key
    calls.push(action)
    return true as never
  })
  await channel.connect({webkit:{messageHandlers:{moDocument:{async postMessage([secret,payload]){
    assert.equal(secret,key)
    assert.equal(key.length,64)
    const r=JSON.parse(payload)
    if(r.op==='ping')return 'ok'
    assert.equal(r.op,'source_page')
    assert.equal(r.line,7)
    return JSON.stringify('原文😀')
  }}}}})
  assert.equal(await channel.invoke('source_page',{tab:'one',line:7}), '原文😀')
  await channel.invoke('open_document',{path:'/example'})
  await channel.invoke('edit',{snapshotSource:'原文'})
  await channel.invoke('edit',{moveCaret:{}})
  await channel.invoke('edit',{text:'甲'.repeat(98305)})
  assert.deepEqual(calls,['connect_document_channel','open_document','edit','edit','edit'])
})

test('握手失败回退，已投递的修改即使没有回包也绝不重放', async () => {
  let edits=0
  const ch=new DocumentChannel(async op=>{
    if(op==='edit')edits++
    return true as never
  })
  await ch.connect({webkit:{messageHandlers:{moDocument:{postMessage:async()=>{throw Error('故障')}}}}})
  await ch.invoke('edit',{tab:'t'})
  assert.equal(edits,1)
  await ch.connect({webkit:{messageHandlers:{moDocument:{postMessage:async([,text])=>{
    if(JSON.parse(text).op==='ping')return 'ok'
    edits++;throw Error('响应丢失')
  }}}}})
  await assert.rejects(ch.invoke('edit',{tab:'t'}),/响应丢失/)
  assert.equal(edits,2)
})

test('整篇撤销和源码替换的压缩索引恢复独立块，保留复杂块，不缓存原数组', async()=>{
  const ch=new DocumentChannel(async()=>true as never)
  await ch.connect({webkit:{messageHandlers:{moDocument:{postMessage:async([,text])=>{
    const {op}=JSON.parse(text)
    if (op==='ping')return 'ok'
    const edit={block_count:4,meta:[],full:true}
    return JSON.stringify({...(op==='source_edit'?{out:edit}:edit),
      compact_layout:[[3,1,3,3,0,1,5,2],{kind:8,table_cols:2,u16_start:15,start_line:7}]})
  }}}}})
  for (const cmd of ['source_edit','undo','redo','edit']){
    const out=await ch.invoke<any>(cmd,{tab:'test'})
    const rows=(out.out??out).meta
    assert.deepEqual(rows.map((r:any)=>r.u16_start),[0,5,10,15])
    assert.deepEqual(rows.map((r:any)=>r.start_line),[1,3,5,7])
    assert.equal(rows[3].table_cols,2)
    assert.ok(!('compact_layout' in out))
    rows[1].start_line=12
    assert.equal(rows[0].start_line,1)
  }
})
