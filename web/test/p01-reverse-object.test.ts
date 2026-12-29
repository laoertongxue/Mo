import assert from 'node:assert/strict'
import test from 'node:test'
import { editImage, changeImagePath, resetImageWidth } from '../src/editor/image-tools.ts'
import { imageWidthChange } from '../src/editor/markdown-compatibility.ts'
import { withImageAlt } from '../src/markup-edit.ts'
import { objectChange, type ObjectAction, type ObjectTarget } from '../src/editor/object-edit.ts'

const pic = '![邻图](x)'
const table = '| 甲 | 乙 |\r\n|---|---|\r\n| 1 | 2 |\r\n<!-- mo-cols: 120,0 -->'
const graph = '  ~~~~mermaid\r\n  mindmap\r\n    root((根))\r\n      子项\r\n  ~~~~~'
const image = (s: number, token: string, occurrence = 0): ObjectTarget =>
  ({ kind: 'image', url: 'x', occurrence, range: { s, e: s + token.length } })
const md: ObjectTarget = { kind: 'table', html: false }
const diagram: ObjectTarget = { kind: 'diagram' }

function apply(raw: string, target: ObjectTarget, action: ObjectAction, start = 0, next?: number) {
  const plan = objectChange(raw, start, next, target, action)
  assert.ok(plan, action)
  return raw.slice(0, plan.start) + plan.text + raw.slice(plan.end)
}

test('带宽度的引用图与同路径行内图混排，只删选中的引用图', () => {
  const ref = '![图][id]'
  const left = '段首😀'
  const right = '中间' + pic + '段尾\n\n[id]: x'
  const raw = left + ref + '{width=40}' + right
  assert.equal(apply(raw, image(left.length, ref), 'delete'), left + right)
})

test('复制带宽度的引用图，不复制同路径邻图、图注或链接定义', () => {
  const ref = '![图][id]'
  const token = ref + ' {width=40}'
  const tail = '注释' + pic + '\n\n[id]: x'
  assert.equal(apply(token + tail, image(0, ref), 'duplicate'), token + token + tail)
})

test('源码区间失配时不可按同路径序号猜测另一张图片', () => {
  for (const action of ['delete', 'duplicate'] as const) {
    assert.equal(objectChange('说明' + pic, 0, undefined, image(0, '说明'), action), null)
  }
})

test('无区间的 HTML 图片只在 HTML 同图内计数，数量不符拒绝编辑', () => {
  const left = '![引用][id] <img src="x" alt="一"> '
  const tag = '<img src="x" alt="二">'
  const right = ' 说明 ' + pic + '\n\n[id]: x'
  const target = { kind: 'image', url: 'x', range: null, occurrence: 1, htmlCount: 2 } as const
  const raw = left + tag + right
  assert.equal(apply(raw, target, 'delete'), left + right)
  assert.equal(apply(raw, target, 'duplicate'), left + tag + tag + right)
  assert.equal(objectChange(raw, 0, undefined, { ...target, htmlCount: 3 }, 'delete'), null)
})

test('全角空格和不换行空格属于未选中内容', () => {
  assert.equal(apply('\u3000' + pic + '\u00a0', image(1, pic), 'delete'), '\u3000\u00a0')
  const html = '<table><tr><td>一</td></tr></table>'
  assert.equal(objectChange(html + '\u3000', 0, undefined, { kind: 'table', html: true }, 'delete'), null)
})

test('长文中引用列表的第二张图只提交目标区间，避免原生端规范化邻行的换行符', () => {
  const head = '长段落😀\r\n\r\n'.repeat(2048)
  const left = '> - 甲 ' + pic + '\n> - 乙😀'
  const token = pic + '{width=88}'
  const right = '保留\r\n> - 丙 ' + pic
  const raw = head + left + token + right + '\r\n\r\n尾段'
  const start = head.length + left.length
  const end = start + token.length
  for (const action of ['delete', 'duplicate'] as const) {
    const plan = objectChange(raw, head.length, raw.indexOf('尾段'), image(left.length, pic, 1), action)
    assert.ok(plan && plan.start >= start && plan.end <= end)
    assert.equal(raw.slice(0, plan.start) + plan.text + raw.slice(plan.end),
      raw.slice(0, start) + (action === 'delete' ? '' : token + token) + raw.slice(end))
  }
})

for (const [label, src, target, indent] of [
  ['图片', pic, image(0, pic), '   '],
  ['表格', table, md, '  '],
  ['思维导图', graph, diagram, ''],
] as const) {
  test(label + '前后插段、复制和删除保留 CRLF、原对象缩进和下一段缩进', () => {
    const head = '上文😀\r\n\r\n'
    const tail = '\r\n\r\n  下文'
    const block = indent + src
    const raw = head + block + tail
    const edit = (action: ObjectAction) => apply(raw, target, action, head.length + indent.length, raw.indexOf('下文'))
    assert.equal(edit('before'), head + '\u200b\r\n\r\n' + block + tail)
    assert.equal(edit('after'), head + block + '\r\n\r\n\u200b' + tail)
    assert.equal(edit('duplicate'), head + block + '\r\n\r\n' + block + tail)
    assert.equal(edit('delete'), head + '  下文')
    assert.equal(apply(head + block, target, 'delete', head.length + indent.length), '上文😀')
  })
}

test('单换行紧贴长文的思维导图删除后前后文仍分段，未闭合围栏不删', () => {
  const head = '正文😀'.repeat(12000) + '\r\n'
  const raw = head + graph + '\r\n   下文'
  assert.equal(apply(raw, diagram, 'delete', head.length, raw.indexOf('下文')), head + '\r\n   下文')
  assert.equal(objectChange(raw.replace('~~~~~', '~~~'), head.length, undefined, diagram, 'delete'), null)
})

test('不把含嵌套表的外层容器或并排两表当成独立表删除', () => {
  const html = '<table><tr><td>内容</td></tr></table>'
  for (const src of ['<div>上' + html + '下</div>', html + html, html + '说明']) {
    for (const action of ['delete', 'duplicate'] as const) {
      assert.equal(objectChange(src, 0, undefined, { kind: 'table', html: true }, action), null)
    }
  }
})

test('引用式宽度和图注只改指定图片，不影响同路径行内图与公共定义', () => {
  const token = '![目标][same]{width=64}'
  const src = '首' + token + '甲<img src="x" width="40">乙![尾](x){width=48}\n\n[same]: x'
  const ref = { start: 1, token }
  assert.equal(imageWidthChange(src, 'x', ref, 240).text, src.replace('64', '240'))
  assert.equal(imageWidthChange('前' + src, 'x', ref, 240).text, '前' + src)
  assert.equal(editImage(src, 'x', ref, resetImageWidth), src.replace('{width=64}', ''))
  assert.equal(editImage(src, 'x', ref, s => withImageAlt(s, '', '中文')), src.replace('目标', '中文'))
  assert.equal(editImage(src, 'x', ref, s => changeImagePath(s, 'a b.png')), src.replace('[same]', '(a%20b.png)'))
  assert.equal(withImageAlt('![目标][]', '', '新图注'), '![新图注][目标]')
})
