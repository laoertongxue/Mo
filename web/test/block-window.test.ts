import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readBlockWindow, absoluteChange } from '../src/editor/block-window.ts'
import { planBlockMove } from '../src/block-move.ts'
import { objectChange } from '../src/editor/object-edit.ts'

function fixture(raw: string, starts: number[]) {
  const meta = (i:number) => i < starts.length ? { u16_start: starts[i] } : undefined
  const bytes: number[] = []
  const read = async <T>(cmd:string,args:Record<string,unknown>) => {
    if (cmd === 'source_page') {
      const a=Number(args.at)
      return {version:8, origin:a, extent:raw.length, raw:'', crlf:raw.includes('\r\n')} as T
    }
    assert.equal(cmd,'source_slice')
    assert.equal(args.version,8)
    const a=Number(args.start),b=Number(args.end)
    assert.ok(b-a<=98304)
    const value=raw.slice(a,b-a===98304 ? b-1 : b)
    bytes.push(value.length)
    return value as T
  }
  return {meta,read,bytes}
}

test('段落移动、删除、复制在局部窗口与全稿坐标下一致，覆盖首末段和缩进',async()=>{
  for(const eol of ['\n','\r\n']){
    const rows=['甲','  缩进 😀','乙','丙','丁','最后一行']
    const raw=rows.join(eol+eol)
    const starts=rows.map(r=>raw.indexOf(r.trim()))
    const {meta,read}=fixture(raw,starts)
    for(const i of rows.keys()){
      for(const j of rows.keys()){
        if(i===j)continue
        const w=await readBlockWindow('tag',meta,i,j,true,read)
        const plan=planBlockMove(w.text,w.starts,i-w.first,j-w.first,{kind:0,raw:1})
        assert.ok(plan)
        assert.deepEqual(absoluteChange(plan,w.origin),planBlockMove(raw,starts,i,j,{kind:0,raw:1}))
      }
      for (const action of ['before','after','delete','duplicate'] as const) {
        const w=await readBlockWindow('tag',meta,i,i,true,read)
        const k=i-w.first
        const plan=objectChange(w.text,w.starts[k],w.starts[k+1],{kind:'block'},action)
        assert.ok(plan)
        assert.deepEqual(absoluteChange(plan,w.origin),objectChange(raw,starts[i],starts[i+1],{kind:'block'},action))
      }
    }
  }
})

test('长稿按实际返回长度跨页续读，旧版本中断，不读取无关正文', async()=>{
  const raw='甲'.repeat(5_000_000)+'\n\n'+'片段'.repeat(70000)+'\n\n末段'
  const starts=[0,5_000_002,raw.length-2]
  const {meta,read,bytes}=fixture(raw,starts)
  const part=await readBlockWindow('t',meta,1,1,false,read)
  assert.equal(part.text,raw.slice(starts[1],starts[2]))
  assert.deepEqual(bytes,[98303,part.text.length-98303])
  await assert.rejects(readBlockWindow('t',meta,1,1,false,(cmd,args)=>{
    if (cmd==='source_slice')throw Error('过期版本')
    return read(cmd,args)
  }),/过期版本/)
})
