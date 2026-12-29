import test from 'node:test'
import assert from 'node:assert/strict'
import { planBlockMove, blockDropIndex } from '../src/block-move.ts'
import { objectChange } from '../src/editor/object-edit.ts'

const move = (text: string, starts: number[], from: number, to: number) => {
  const plan = planBlockMove(text, starts, from, to)!
  return text.slice(0, plan.start) + plan.text + text.slice(plan.end)
}

test('向上向下的落点均为段界，原位松手无操作', () => {
  assert.deepEqual([0,1,2,3,4,5].map(slot=>blockDropIndex(2,slot,5)), [0,1,null,null,3,4])
  assert.equal(blockDropIndex(2,6,5),null)
  assert.equal(blockDropIndex(-1,0,5),null)
})

test('完整保留缩进、行末双空格、CRLF 和文首空行', () => {
  const src='\r\n  甲😀  \r\n\r\n乙\r\n\r\n  丙\r\n'
  const starts=['甲','乙','丙'].map(s=>src.indexOf(s))
  assert.equal(move(src,starts,0,2),'\r\n乙\r\n\r\n  丙\r\n\r\n  甲😀  \r\n')
  assert.equal(move(src,starts,2,0),'\r\n  丙\r\n\r\n  甲😀  \r\n\r\n乙\r\n')
})

test('单换行标题与正文换位不会把左右普通段落合并', () => {
  assert.equal(move('甲\n# 节\n乙',[0,2,6],1,2),'甲\n\n乙\n\n# 节')
  assert.equal(move('甲\n# 节\n乙',[0,2,6],0,1),'# 节\n\n甲\n\n乙')
})

test('拒绝失效区间、混合行尾和行内落点', () => {
  for (const starts of [[0,0],[0,1],[0,10],[0,2.5]]) assert.equal(planBlockMove('甲乙\n\n丙',starts,0,1),null)
  assert.equal(planBlockMove('甲\r\n\n乙',[0,4],0,1),null)
})

test('段落副本和删除保留相邻内容，插入操作不改变原稿其余字符', () => {
  const s='上文\n\n  **正文**\n\n下文'
  for(const action of ['before','after','duplicate','delete'] as const) {
    const plan=objectChange(s,s.indexOf('**'),s.indexOf('下文'),{kind:'block'},action)!
    const next=s.slice(0,plan.start)+plan.text+s.slice(plan.end)
    assert.ok(next.startsWith('上文\n\n') && next.endsWith('\n\n下文'))
    if (action==='delete') assert.equal(next,'上文\n\n下文')
    else if (action==='duplicate') assert.equal(next,'上文\n\n  **正文**\n\n  **正文**\n\n下文')
    else assert.equal(next.replace('\u200b\n\n',''),s)
  }
})
