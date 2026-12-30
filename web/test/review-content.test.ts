import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyLink, placeholder, printableWidth, ContentReview } from '../src/export/review-content.ts'
import type { Issue } from '../src/export/preflight.ts'
import { assignHeadingAnchors, findHeading } from '../src/export/heading-anchors.ts'
import { functionSource } from './sources.ts'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

test('导出前检查区分外链、相对路径、文内锚点、损坏地址和未检查范围', () => {
  for (const url of ['https://example.org/', '//example.org/']) assert.equal(classifyLink(url), 'network')
  for (const url of ['', '#', 'http://', 'http://[bad']) assert.equal(classifyLink(url), 'invalid')
  for (const url of ['file:///tmp/路径', '../资料', '/外部', 'C:\\跨盘', 'x'.repeat(4097)]) assert.equal(classifyLink(url), 'unknown')
  assert.equal(classifyLink('附件/原件%20PDF.pdf#p1'), 'relative')
  assert.equal(classifyLink('#附录'), 'anchor')
  assert.equal(classifyLink('mailto:example@example.org'), 'contact')
})

test('模板占位和超宽表按实际打印纸张判断，常规花括号与完成说明不误判', () => {
  assert.equal(placeholder('给{{ 客户名 }}的函'), '{{ 客户名 }}')
  assert.equal(placeholder('【待补充：收件人】'), '【待补充：收件人】')
  for (const text of ['{客户}', '【待办】', '【待确认后寄出】','{{1+2}}']) assert.equal(placeholder(text), undefined)
  assert.equal(printableWidth('A4', '16mm'), 672)
  assert.equal(printableWidth('Letter', '24mm'), 634)
})

test('HTML 标题锚点按顺序消歧，保留后置显式编号、空标题和容器 ID，重复执行不漂移', () => {
  const titles = ['附录','  ','附录','交付  QA','附录-1','Content','自定义']
  const rows = titles.map((textContent,i) => ({textContent,id:i===6?'附录-1':'',getAttribute:()=>null}))
  const stage = {querySelectorAll:(selector:string)=>selector.startsWith('h1,') ? rows : rows.filter(x=>x.id)} as unknown as HTMLElement
  for(let round=0;round<2;round++) {
    assignHeadingAnchors(stage)
    assert.deepEqual(rows.map(h=>h.id), ['附录','','附录-2','交付-qa','附录-1-1','content-1','附录-1'])
  }
})

test('文内跳转以真实目标为准，重复标题可独立跳转，等大纲期间切换或编辑会中止', async () => {
  const list = ['另一节','附录','附录','QA 明细'].map((text,i)=>({text,block:i,u16_start:i*20}))
  assert.equal(findHeading(list,'qa-明细'),list[3])
  assert.equal(findHeading(list,'不存在'),undefined)
  for(const mode of ['current','rev','tab','visit','removed']){
    let owner={id:'one',rev:1}
    const editorState={historyVisit:{}}
    const jumps:number[][]=[]
    let click!: (e:object)=>void
    const a={dataset:{},textContent:'另一节',isConnected:true,closest:()=>null,
      getAttribute:()=> '#%E9%99%84%E5%BD%95-1',addEventListener:(type:string,fn:typeof click)=>{if(type==='click')click=fn}}
    const context={editorState,cur:()=>owner,invoke:async()=>list,findHeading,
      jumpTo:(b:number,p:number)=>jumps.push([b,p]),renderStats:()=>assert.fail('跳转失败')}
    const wire=runInNewContext(stripTypeScriptTypes(functionSource('editor/blocks','wireDocAnchors'))+'\nwireDocAnchors',context)
    wire({querySelectorAll:()=>[a]})
    click({preventDefault(){}})
    if(mode==='rev')owner.rev++
    if(mode==='tab')owner={id:'two',rev:1}
    if(mode==='visit')editorState.historyVisit={}
    if(mode==='removed')a.isConnected=false
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(jumps,mode==='current'?[[2,40]]:[])
  }
})

test('预检去重并分批，仅查询本地相对路径。保留每一处定位，忽略查询参数，支持向后引用', async () => {
  const review = new ContentReview()
  const links = (values: string[]) => ({
    querySelector: () => null,
    querySelectorAll: (selector: string) => selector === 'a[href]' ? values.map(v => ({getAttribute:()=>v,closest:()=>null})) : [],
  } as unknown as HTMLElement)
  review.inspect(links(['//example.org/?private', '图册.pdf?参数=1', '#%E9%99%84%E5%BD%95']), 2, 672)
  review.inspect(links(['图册.pdf#1', ...Array.from({length:128}, (_, i) => i+'.md')]), 3, 672)
  review.inspect({...links([]),querySelectorAll:(selector:string)=>selector.startsWith('h1,') ? [{textContent:'附录'}] : []} as unknown as HTMLElement, 4, 672)
  const issues: Issue[] = []
  const batches: string[][] = []
  await review.finish(issues, async paths => {
    batches.push(paths)
    return paths.map(p => p !== '图册.pdf')
  })
  assert.equal(review.network, 1)
  assert.deepEqual(batches.map(b => b.length), [128, 1])
  assert.equal(batches[0][0], '图册.pdf')
  assert.deepEqual(issues.map(i => i.block), [2,3])
  assert.ok(issues.every(i => i.note && i.message.includes('本地文件')))
})
