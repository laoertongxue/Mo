import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localSelection, pageInput, point, projectSelection } from '../src/editor/source-pages.ts'
import { SourceLines } from '../src/editor/source-window.ts'
import { normalizeSource } from '../src/proxy.ts'

function fixture() {
  const page = { origin:500000, first:3021, total:6800, extent:1100000, version:2, crlf:true, raw:'甲😀\r\n乙\r\n丙' }
  return { page, tab:'one', lines:new SourceLines(normalizeSource(page.raw)) }
}

test('反向选区在页内往返，CRLF、代理对均按原始偏移计算', () => {
  const {page} = fixture()
  const selected = localSelection(page, 3, 6, 'backward')
  assert.deepEqual(selected, {start:500003,end:500008,direction:'backward'})
  assert.deepEqual(projectSelection(page,selected), {start:3,end:6,direction:'backward',clipped:false})
  assert.deepEqual(projectSelection(page,{...selected,start:0,end:page.extent}),
    {start:0,end:7,direction:'backward',clipped:true})
})

test('连续输入不用等上次回包，第二次删除基于插入后的原始范围', () => {
  const owner = fixture()
  const one = pageInput(owner,'甲😀\n换\n乙\n丙',6)!
  const two = pageInput(owner,'甲😀\n换\n\n丙',6)!
  assert.deepEqual([one.start,one.end,one.text],[500005,500005,'换\r\n'])
  assert.deepEqual([two.start,two.end,two.text],[500008,500009,''])
  assert.equal(owner.page.raw,'甲😀\r\n换\r\n\r\n丙')
  assert.equal(owner.page.extent,1100002)
  assert.equal(owner.page.total,6801)
  assert.equal(pageInput(owner,'甲😀\n换\n\n丙',6),undefined)
})

test('全文、跨页及视口之外的输入只修改真实选区，后续输入跟随原位置', () => {
  for (const [start,end,before,after] of [[0,1100000,'',''],[300000,500005,'','乙\n丙'],
    [500003,600000,'甲😀',''],[40,40,'','甲😀\n乙\n丙'],[890000,890000,'甲😀\n乙\n丙','']] as const) {
    const owner=fixture()
    const op=pageInput(owner,before+'改'+after,before.length+1,{...point(start),end})!
    assert.deepEqual([op.start,op.end,op.text],[start,end,'改'])
    const offset=start+1-owner.page.origin
    const norm=normalizeSource(owner.page.raw)
    const next=pageInput(owner,norm.slice(0,offset)+'字'+norm.slice(offset),offset+1)!
    assert.deepEqual([next.start,next.end,next.text],[start+1,start+1,'字'])
  }
})

import { ScrollPages } from '../src/editor/source-pages.ts'

test('回滚页只读副本有界，修改、切标签、变更版本及改变视口均不复用错误片段', () => {
  const cache = new ScrollPages()
  const {page, tab} = fixture()
  const expected = page.raw
  cache.remember(tab, page, 40, 50)
  page.raw = '改动'
  const first = cache.get(tab,2,40,50)!
  assert.equal(first.raw, expected)
  first.raw = '另一次改动'
  assert.equal(cache.get(tab,2,40,50)!.raw,expected)
  assert.equal(cache.get(tab,3,40,50),undefined)
  assert.equal(cache.get('two',2,40,50),undefined)
  assert.equal(cache.get(tab,2,41,50),undefined)
  for(let i=0;i<13;i++) cache.remember(tab,page,40,i)
  assert.equal(cache.get(tab,2,40,0),undefined)
  cache.remember(tab,{...page,raw:'甲'.repeat(70000)},40,70)
  cache.remember(tab,{...page,raw:'乙'.repeat(70000)},40,71)
  assert.equal(cache.get(tab,2,40,70),undefined)
  cache.clear()
  assert.equal(cache.get(tab,2,40,71),undefined)
})
