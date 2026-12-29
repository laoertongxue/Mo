import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { modules } from './sources.ts'
import { imageLayoutChange, imageSizeable, standaloneImage, type ImageAction } from '../src/editor/image-layout.ts'
import { objectChange } from '../src/editor/object-edit.ts'

const picture = '![山😀](<图 片.png> "保留标题")'
const center = '<!-- mo-image:center -->'
const right = '<!-- mo-image:right -->'
const sized = picture + '{width=88}'
const apply = (raw: string, plan: ReturnType<typeof imageLayoutChange>) => {
  assert.ok(plan)
  return raw.slice(0, plan.start) + plan.text + raw.slice(plan.end)
}
function update(src: string, action: ImageAction) {
  const layout = standaloneImage(src)
  assert.ok(layout)
  return apply(src, imageLayoutChange(src, 0, undefined, layout, action))
}

test('单图排版只替换自己的注释，保留路径、转义、标题、引用、缩进和换行', () => {
  for (const src of [sized, '![山\\]水](x(y).png)', '![山][id] {width=64}', '![山][]', '![山]', '<img src="x" alt="猫">']) {
    const raw = '  ' + src + '  \r\n'
    const centered = update(raw, { align: 'center' })
    assert.equal(centered, '  ' + src + center + '  \r\n')
    const aligned = update(centered, { align: 'right' })
    assert.equal(aligned, centered.replace(center, right))
    assert.equal(update(aligned, { align: 'left' }), raw)
  }
})

test('调整大小沿用原有宽度后缀或 HTML 属性，不转换 Markdown，不触碰同路径图和定义', () => {
  const ref = '![甲][id]'
  for (const token of [picture, ref]) {
    const src = token + right
    assert.equal(update(src, { width: 128 }), token + '{width=128}' + right)
    assert.equal(update(token + ' {width=44}' + right, { width: 8 }), token + ' {width=32}' + right)
    assert.equal(update(token + '{width=44}' + right, { width: null }), src)
  }
  const tag = '<img alt="图 width=88" src="cat" width="48">'
  assert.equal(update(tag + center, { width: 1700 }), tag.replace('48', '1600') + center)
  assert.equal(update(tag + center, { width: null }), tag.replace(' width="48"', '') + center)
  const raw = picture + '\n\n' + ref + '\n\n[id]: x'
  const plan = imageLayoutChange(raw, raw.indexOf(ref), raw.indexOf('[id]:'), standaloneImage(ref)!, { width: 200 })
  assert.equal(apply(raw, plan), raw.replace(ref, ref + '{width=200}'))
})

test('多图、混排、其他注释、嵌套容器、代码和不明确的目标均放弃', () => {
  for (const raw of [picture + picture, '前' + picture, picture + '后', picture + '\n说明', '> ' + picture,
    '- ' + sized, '[' + picture + '](x)', '`' + picture + '`', sized + '<!-- 备注 -->', picture + '\u3000',
    '<img src="x"><img src="y">', '![图][id] ![图][id]', sized + center + right]) assert.equal(standaloneImage(raw), null, raw)
  const layout = standaloneImage(picture)!
  for (const src of [sized, picture + '说明', picture + '\n\n[id]: x', '新' + picture]) {
    assert.equal(imageLayoutChange(src, 0, undefined, layout, { align: 'right' }), null)
  }
  for (const html of ['<img height="40" src="x">', '<img src="x" style="width: 4em">']) {
    assert.equal(imageLayoutChange(html, 0, undefined, standaloneImage(html)!, { width: 320 }), null)
  }
})

test('图片跨段移动只需一次替换，双向覆盖首尾、相邻、同路径图、空行、缩进和 CRLF', () => {
  for (const eol of ['\n', '\r\n']) for (const trailing of ['', eol, eol.repeat(3)]) {
    const gap = eol.repeat(2)
    const others = ['  甲😀', picture, '> 引用' + eol + '> 下一行', '  末尾  ']
    const image = '   ' + sized + right
    const layout = standaloneImage(sized + right)!
    for (let from = 0; from <= others.length; from++) {
      const blocks = others.toSpliced(from, 0, image)
      const raw = blocks.join(gap) + trailing
      const starts = blocks.map((b, i) => blocks.slice(0, i).join(gap).length + (i ? gap.length : 0) + b.length - b.trimStart().length)
      for (let to = 0; to <= others.length; to++) {
        const slot = starts[to > from ? to + 1 : to] ?? raw.length
        const plan = imageLayoutChange(raw, starts[from], starts[from + 1], layout, { slot })
        if (to === from) assert.equal(plan, null)
        else assert.equal(apply(raw, plan), others.toSpliced(to, 0, image).join(gap) + trailing)
      }
    }
  }
})

test('不可用落点与会被编辑器统一换行的区间不写入，单换行标题保留独立段', () => {
  const layout = standaloneImage(picture)!
  const raw = picture + '\n\n乙'
  for (const slot of [0, picture.length, picture.length + 2, -1, NaN, raw.length + 1])
    assert.equal(imageLayoutChange(raw, 0, picture.length + 2, layout, { slot }), null)
  const mixed = raw + '\r\n尾'
  assert.equal(imageLayoutChange(mixed, 0, picture.length + 2, layout, { slot: mixed.length }), null)
  const tight = picture + '\n# 标题\n下文'
  assert.equal(apply(tight, imageLayoutChange(tight, 0, picture.length + 1, layout, { slot: tight.indexOf('下') })),
    '# 标题\n\n' + picture + '\n\n下文')
})

test('删除和复制带排版的单图不残留注释，也不会吞掉下一段', () => {
  const img = sized + center
  const raw = img + '\n\n尾'
  const target = { kind: 'image', url: '图 片.png', range: { s: 0, e: picture.length }, occurrence: 0 } as const
  assert.equal(apply(raw, objectChange(raw, 0, img.length + 2, target, 'duplicate')), img + '\n\n' + raw)
  assert.equal(apply(raw, objectChange(raw, 0, img.length + 2, target, 'delete')), '尾')
})

// 和项目的 markdown-compatibility-flow 用例一致，只替换 DOM 和外部依赖，执行真实的事件处理函数。
const code = stripTypeScriptTypes(modules('editor/image-controls'))
  .replace(/^import [^']*'[^']+';?/gm, '').replace(/^export /gm, '')

class Element extends EventTarget {
  dataset: Record<string, string> = {}
  style = { width: '64px' }
  children: Element[] = []
  classList = { add() {}, remove() {} }
  isConnected = false
  clientWidth = 400
  setAttribute() {}
  append(el: Element) { Object.assign(el, { parentElement: this, isConnected: true }); this.children.push(el) }
  remove() { this.isConnected = false }
  getBoundingClientRect() { return { top: 20, bottom: 70, height: 50, width: 64, left: 12 } }
}
function controls() {
  const blocks = [0, 1, 2].map(index => {
    const block = new Element()
    block.dataset.index = String(index)
    return block
  })
  const image = Object.assign(new Element(), { closest: () => blocks[1] })
  const document = Object.assign(new EventTarget(), { createElement: () => new Element(), body: new Element(), closest: () => blocks[2] })
  const scroller = Object.assign(new EventTarget(), { contains: () => true })
  const window = new EventTarget()
  const v = { metaCount: () => 3, metaAt: (i: number) => ({ kind: 0, u16_start: i * 80 }), nodeAt: (i: number) => blocks[i] }
  const controller = new AbortController()
  const bar = new Element(), actions: ImageAction[] = []
  let valid = true
  const resize = runInNewContext(code + '\nimageControls(bar, 1, config)', {
    window, document, scroller, AbortController, imageSizeable, content: scroller, editorState: { v },
    KIND: { CODE: 5, HTML: 6 }, bar, getComputedStyle: () => ({ paddingLeft: '16px', paddingRight: '16px' }),
    config: { image, layout: standaloneImage(sized + right), current: () => valid && !controller.signal.aborted,
      signal: controller.signal, run: (a: ImageAction) => actions.push(a) },
  })
  const data = new Map()
  const dataTransfer = { clearData: () => data.clear(), setData: (k: string, v: string) => data.set(k, v),
    getData: (k: string) => data.get(k), get types() { return [...data.keys()] } }
  const drag = (el: EventTarget, type: string, clientY = 68) =>
    el.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { dataTransfer, clientY }))
  const pointer = (type: string, clientX: number) => {
    const event = Object.assign(new Event(type), { button: 0, pointerId: 1, clientX })
    if (type === 'pointerdown') resize(event)
    else window.dispatchEvent(event)
  }
  return { image, grip: bar.children[0], document, actions, drag, pointer, data, controller, invalidate: () => { valid = false } }
}

test('拖动必须来自当前选区，拒绝伪造格式、旧目标和重复投递，取消后移除落点线', () => {
  const c = controls()
  const mime = 'application/x-mo-image'
  c.data.set(mime, '1')
  c.drag(c.document, 'drop')
  c.drag(c.image, 'dragstart')
  assert.deepEqual([...c.data.keys()], [mime])
  assert.equal(c.drag(c.document, 'dragover'), false)
  const line = c.document.body.children[0]
  assert.ok(line.isConnected)
  c.drag(c.image, 'dragend')
  assert.ok(!line.isConnected)
  c.drag(c.grip, 'dragstart')
  c.data.set(mime, '0')
  c.drag(c.document, 'drop')
  assert.equal(c.actions.length, 0)
  c.drag(c.grip, 'dragstart')
  c.drag(c.document, 'drop')
  c.drag(c.document, 'drop')
  assert.equal(JSON.stringify(c.actions), '[{"slot":"end"}]')
  c.drag(c.image, 'dragstart')
  c.invalidate()
  c.drag(c.document, 'drop')
  assert.equal(c.actions.length, 1)
})

test('右对齐反向拖宽，预览不提交，取消、失效与关闭选区均回滚', () => {
  for (const end of ['pointercancel', 'blur', 'abort', 'stale', 'pointerup']) {
    const c = controls()
    c.pointer('pointerdown', 100)
    c.pointer('pointermove', 64)
    assert.equal(c.image.style.width, '100px')
    assert.equal(c.actions.length, 0)
    if (end === 'abort') c.controller.abort()
    else if (end === 'stale') c.invalidate()
    else c.pointer(end, 64)
    c.pointer('pointerup', 64)
    assert.equal(c.image.style.width, '64px')
    assert.equal(JSON.stringify(c.actions), end === 'pointerup' ? '[{"width":100}]' : '[]')
  }
})
