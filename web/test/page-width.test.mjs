import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { dailyReading, matchesPreset, readingPresets, withPreset } from '../src/settings/typography.ts'
import { functionSource, sourceFile } from './sources.ts'

test('首屏正文和日常预设一致，预览版心限于编辑区', () => {
  const base = sourceFile('styles/base.css')
  for (const [name, value] of [
    ['font-size', dailyReading.fontSize + 'px'], ['line-h', 'calc(var(--md-font-size) * ' + dailyReading.lineHeight + ')'],
    ['gap', dailyReading.paraGap + 'px'], ['col-w', dailyReading.colWidth + 'px'],
  ]) assert.ok(base.includes('--md-' + name + ': ' + value + ';'))
  const css = sourceFile('styles/workspace.css')
  assert.match(css, /\[data-page-width='wide'\] #spacer\s*\{\s*--page-measure: 1020px;/)
  assert.match(css, /\[data-page-width='full'\] #spacer\s*\{\s*--page-measure: 100%;/)
})

test('新稿日常与旧稿自定义分别读取，切换预设只改排版', () => {
  const old = { fontSize: 16.5, lineHeight: 1.8, paraGap: 16, colWidth: 680, fontFamily: '宋体' }
  const custom = { ...old, fontSize: 17, lineHeight: 1.7, paraGap: 0, colWidth: 777 }
  const saved = JSON.stringify({ old, custom })
  const source = sourceFile('settings/reading.ts')
  const read = runInNewContext(stripTypeScriptTypes(source.slice(source.indexOf('const READING_KEY'), source.indexOf('export function rememberReading'))
    .replaceAll('export ', '')) + '\nreadingForPath', { dailyReading, localStorage: { getItem: () => saved } })
  assert.deepEqual({ ...read('new') }, { fontSize: 16, lineHeight: 1.625, paraGap: 8, colWidth: 820, fontFamily: '' })
  assert.deepEqual({ ...read('old') }, old)
  assert.equal(matchesPreset(old, dailyReading), false)
  const presets = readingPresets.map(p => withPreset(read('custom'), p))
  assert.deepEqual(presets.map(r => [r.fontSize, r.lineHeight, r.paraGap, r.colWidth]),
    [[15, 1.6, 12, 640], [16, 1.625, 8, 820], [18, 1.9, 20, 744]])
  assert.ok(presets.every((r, i) => matchesPreset(r, readingPresets[i]) && r.fontFamily === custom.fontFamily))
  assert.deepEqual({ ...read('custom') }, custom)
})

test('同一窗口回读页宽，连续预览保持选择与焦点，点外收起，存储受限可用', () => {
  const source = sourceFile('app/toolbar.ts')
  const start = source.indexOf('const moreBtn =')
  const end = source.indexOf('const runCmd =', start)
  const outside = source.indexOf("document.addEventListener('click', (e) =>", end)
  const code = stripTypeScriptTypes(source.slice(start, end) + source.slice(outside, source.indexOf('}, true)', outside) + 8))
  const open = sessionStorage => {
    const element = () => ({
      dataset: {}, setAttribute(k, v) { this[k] = v }, contains(target) { return target === this },
      addEventListener(k, fn) { this[k] = fn }, focus() { document.activeElement = this },
    })
    const ta = element(), trigger = element(), menu = element()
    const widths = ['default', 'wide', 'full'].map(width => ({ ...element(), dataset: { width } }))
    menu.hidden = true
    menu.querySelectorAll = () => widths
    menu.contains = target => widths.includes(target) || target === menu
    const document = { ...element(), documentElement: element(), activeElement: ta,
      querySelector: selector => selector === '#icon-more' ? trigger : menu }
    const layouts = []
    runInNewContext(code, { document, sessionStorage, proxy: { ta }, srcMode: element(),
      relayoutNow: () => layouts.push(document.documentElement.dataset.pageWidth) })
    trigger.click({ stopPropagation() {} })
    const select = index => {
      const target = widths[index]
      let prevented = false
      target.mousedown({ preventDefault() { prevented = true } })
      assert.ok(prevented)
      document.click({ target })
      target.onclick()
      assert.deepEqual(widths.map(b => b['aria-checked']), widths.map(b => String(b === target)))
      assert.equal(menu.hidden, false)
      assert.equal(document.activeElement, ta)
    }
    return { select, layouts, menu, document, trigger, widths }
  }
  const values = new Map([['mo-page-width', 'unknown']])
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }
  const a = open(storage)
  assert.equal(a.widths[0]['aria-checked'], 'true')
  for (const i of [1, 2, 2, 0, 1]) a.select(i)
  assert.deepEqual(a.layouts, ['wide', 'full', 'default', 'wide'])
  a.document.click({ target: {} })
  assert.equal(a.menu.hidden, true)
  assert.equal(a.trigger['aria-expanded'], 'false')
  assert.deepEqual(open(storage).layouts, ['wide'])
  const blocked = () => { throw Error('storage disabled') }
  const b = open({ getItem: blocked, setItem: blocked })
  b.select(2)
  assert.deepEqual(b.layouts, ['full'])
})

test('只补偿可见光标的重排位移，离屏阅读和打字机模式保留原锚点', () => {
  const classes = new Set()
  const scroller = { scrollTop: 0, classList: { contains: name => classes.has(name) }, getBoundingClientRect: () => ({ top: 70, bottom: 770 }) }
  let y, updates = 0
  const v = { relayout() { scroller.scrollTop = 990 }, update() { updates++ } }
  const editorState = { v, activeBlock: 12, viewMode: 'wysiwyg', wholeDoc: false }
  const caretEl = { getBoundingClientRect: () => ({ top: y, bottom: y + 20, height: 20 }) }
  const layout = runInNewContext(stripTypeScriptTypes(functionSource('app/layout', 'relayoutNow').replace('export ', '')) + '\nrelayoutNow',
    { editorState, scroller, caretEl, clearTimeout, relayoutTimer: 0, drawCaret: () => { y -= 52 } })
  y = 200
  layout()
  assert.equal(scroller.scrollTop, 938)
  y = 840
  layout()
  assert.equal(scroller.scrollTop, 990)
  classes.add('typewriter')
  y = 200
  layout()
  assert.equal(scroller.scrollTop, 990)
  assert.equal(updates, 1)
})
