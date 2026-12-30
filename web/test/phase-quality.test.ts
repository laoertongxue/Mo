import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {stripTypeScriptTypes} from 'node:module'
import {functionSource} from './sources.ts'
import {sizeTableColumns,tableColWidths} from '../src/markup-edit.ts'
import {median,p95} from '../src/diagnostics/metrics.ts'
import {editorState,enqueueTabEdit,mergeOpenTabs,seedTabHistory,splitInputBurst,takeMergeSeed} from '../src/editor/session.ts'

test('指针划分撤销组不会让表格、图片和段落手柄绑定的视图失效', async()=>{
  for (const id of ['list','img','table']) {
    seedTabHistory(id)
    const visit=editorState.historyVisit
    const seed:boolean[]=[]
    const job=()=>enqueueTabEdit(id,async()=>{ seed.push(takeMergeSeed()); mergeOpenTabs.add(id) })
    const a=job()
    splitInputBurst(id)
    await Promise.all([a,job(),job()])
    assert.equal(editorState.historyVisit,visit)
    assert.deepEqual(seed,[false,true,false])
    seedTabHistory('other')
    assert.notEqual(editorState.historyVisit,visit)
  }
})

test('20 个样本的 P95 是第 19 个，偶数 P50 取第 10 个，保留最大值',()=>{
  const list=Array.from({length:20},(_,i)=>20-i)
  assert.equal(median(list),10)
  assert.equal(p95(list),19)
  assert.equal(list[0],20)
})

for(const eol of ['\n','\r\n'])test('按内容配宽与恢复等宽逐字节还原 '+JSON.stringify(eol),()=>{
  const src=['| 编号 | 中文项目说明 |','| :-- | --: |','| 0012 | 这是一个很长的说明文字 |'].join(eol)
  const changed=sizeTableColumns(src,0,800)
  const sizes=tableColWidths(changed)
  assert.equal(sizes.length,2)
  assert.ok(sizes[1]>sizes[0])
  assert.equal(sizeTableColumns(changed,0,800,true),src)
  assert.equal(sizeTableColumns(src,0,800,true),src)
  assert.equal(sizeTableColumns(src,0,0),src)
})

for(const fault of ['copy','field','focus','tab','text','revision','ok'])test('剪切在写剪贴板成功且选区、修订和目标都有效时才删字 '+fault,async()=>{
  const owner={id:'x',rev:1}
  let tab=owner,removed=0
  const ta={selectionStart:0,selectionEnd:2,value:'不可丢失'}
  const ctx={
    proxy:{ta,ime:{}},document:{activeElement:ta},srcMode:{},selection:{},editorState:{activeBlock:1},
    copyCellRange:()=>null,hasEditorSelection:()=>true,cur:()=>tab,readOnly:false,renderStats:()=>{},
    gatherCopy:async()=>({plain:'不可',html:'<p>不可</p>'}),
    writeClipboardRich:async()=>{
      if(fault==='field')ta.selectionStart=1
      if(fault==='focus')ctx.document.activeElement={}
      if(fault==='tab')tab={id:'y',rev:1}
      if(fault==='text')ta.value='新的文字'
      if(fault==='revision')owner.rev++
      return fault!=='copy'
    },
    replaceEditorText:async()=>removed++,
  }
  const body=stripTypeScriptTypes(functionSource('editor/clipboard','cutSelection'))
  await runInNewContext(body+'\ncutSelection()',ctx)
  assert.equal(removed,Number(fault==='ok'))
})
