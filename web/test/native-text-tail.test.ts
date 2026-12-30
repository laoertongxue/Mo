import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendGlyphText } from '../src/editor/color-glyphs.ts'

function paragraph(value: string) {
  const text = {nodeType:3,data:value,get length(){return this.data.length},
    appendData(s:string){this.data+=s}, deleteData(start:number,count:number){this.data=this.data.slice(0,start)+this.data.slice(start+count)}}
  const p = {tagName:'P', lastChild:text, classList:{contains:()=>false},querySelector:()=>null,
    src:'0:'+value.length,getAttribute(){return this.src},setAttribute(_:string,v:string){this.src=v}}
  return {host:{firstElementChild:p} as unknown as HTMLElement,p,text}
}
const html=(s:string)=>'<p data-src="0:'+s.length+'">'+s+'</p>\n'
test('段末中英文和连续 emoji 使用同一文本节点并保留 UTF-16 坐标',()=>{
  let before='甲'
  const {host,p,text}=paragraph(before)
  for(const change of '😀 界a😀。'.repeat(200)){
    const next=before+change
    assert.ok(appendGlyphText(host,html(before),html(next)))
    assert.equal(p.lastChild,text)
    assert.equal(text.data,next)
    assert.equal(p.src,'0:'+next.length)
    before=next
  }
  for(const change of Array.from(before.slice(1)).reverse()){
    const next=before.slice(0,-change.length)
    assert.ok(appendGlyphText(host,html(before),html(next)))
    assert.equal(text.data,next)
    before=next
  }
})
test('中间修改、转义、格式变化和过期坐标均回退整段渲染',()=>{
  const {host,p,text}=paragraph('甲乙')
  for(const s of ['甲改','改甲乙','甲乙&amp;','甲乙<b>','甲乙==','甲乙\u200d','甲乙\ud83d','甲乙\u0301'])
    assert.equal(appendGlyphText(host,html('甲乙'),html(s)),false)
  p.src='0:1'
  assert.equal(appendGlyphText(host,html('甲乙'),html('甲乙丙')),false)
  assert.equal(text.data,'甲乙')
})
