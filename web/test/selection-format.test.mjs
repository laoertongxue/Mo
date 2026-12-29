import test from 'node:test'
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { applyInline } from '../src/inline-format.ts'
import { projectVisible } from '../src/caret-project.ts'
import { canChangeBlock, changeSelectionBlock } from '../src/editor/selection-block.ts'
import { KIND } from '../src/virtual.ts'
import { functionSource, sourceFile } from './sources.ts'

function edit(src, r) {
  const after = src.slice(0, r.start) + r.text + src.slice(r.end)
  return [after, after.slice(r.selStart, r.selEnd)]
}

test('正文、各级标题、列表、引用按块转换并保留反向局部选区', () => {
  const body = '先写**目标**🙂'
  for (const [cmd, prefix] of [
    ['p', ''], ['ul', '- '], ['ol', '1. '], ['quote', '> '],
    ...Array.from({ length: 6 }, (_, i) => ['h' + (i+1), '#'.repeat(i+1) + ' ']),
  ]) {
    const result = changeSelectionBlock(body, KIND.PARAGRAPH, 6, 4, cmd)
    assert.deepEqual(edit(body, result), [prefix + body, '目标'])
    assert.equal(result.selectionOnly, cmd === 'p')
  }
  for (const raw of ['## 目标 ##', '目标\r\n---', '> 目标', '3) 目标']) {
    const at = raw.indexOf('目标')
    const kind = raw.startsWith('>') ? KIND.QUOTE : raw.startsWith('3') ? KIND.LIST : KIND.H2
    assert.deepEqual(edit(raw, changeSelectionBlock(raw, kind, at, at+2, 'p')), ['目标', '目标'])
  }
})

test('列表保留未选项、行尾和当前内容，避免正文成为前一项的续行', () => {
  const raw = '- 甲\r\n- 乙\r\n- 丙\r\n- 丁'
  const a = raw.indexOf('乙'), b = raw.indexOf('- 丁')
  assert.deepEqual(edit(raw, changeSelectionBlock(raw, KIND.LIST, a, b, 'ol')),
    ['- 甲\r\n1. 乙\r\n1. 丙\r\n- 丁', '乙\r\n1. 丙'])
  assert.deepEqual(edit(raw, changeSelectionBlock(raw, KIND.LIST, a, a+1, 'p')),
    ['- 甲\r\n\r\n乙\r\n- 丙\r\n- 丁', '乙'])
  const numbered = '1. 甲\n2. 乙\n3. 丙'
  assert.deepEqual(edit(numbered, changeSelectionBlock(numbered, KIND.LIST, 8, 9, 'p')),
    ['1. 甲\n\n乙\n\n3. 丙', '乙'])
})

test('表格、代码、公式和 HTML 不允许直接改块类型', () => {
  for (const kind of [KIND.CODE, KIND.HTML, KIND.TABLE, KIND.REFDEF, KIND.RULE, KIND.ALERT]) {
    assert.ok(!canChangeBlock(kind))
    assert.equal(changeSelectionBlock('text', kind, 0, 1, 'h2'), null)
  }
  assert.equal(changeSelectionBlock('$$\nx\n$$', KIND.PARAGRAPH, 3, 4, 'p'), null)
})

test('高亮、强调、清除格式可连续操作，保留选区、字面代码、带括号地址和未选文字', () => {
  const src = '先写目标。'
  const hi = applyInline(src, 4, 2, 'highlight')
  const [marked] = edit(src, hi)
  const strong = applyInline(marked, hi.selStart, hi.selEnd, 'bold')
  const [both, visible] = edit(marked, strong)
  assert.equal(both, '先写<mark>**目标**</mark>。')
  assert.equal(visible, '目标')
  assert.deepEqual(edit(both, applyInline(both, strong.selEnd, strong.selStart, 'clear-format')), [src, '目标'])
  assert.deepEqual(edit('**先写目标**', applyInline('**先写目标**', 3, 5, 'clear-format')), ['**先**写目**标**', '写目'])
  assert.equal(applyInline('**甲** 和 **乙**', 5, 8, 'clear-format').selectionOnly, true)
  assert.equal(applyInline('[目标](https://a/b(c))', 1, 3, 'clear-format').text, '目标')
  assert.equal(projectVisible(applyInline('`**原文**`', 1, 7, 'clear-format').text).text, '**原文**')
  assert.equal(applyInline('普通', 0, 2, 'clear-format').selectionOnly, true)
})

test('高级显示与旧折叠偏好分开存取，未设置或本地存储不可读时默认不显示', () => {
  const source = sourceFile('settings/preferences.ts')
  const code = source.slice(source.indexOf('const PREF ='), source.indexOf('export const configState')).replace('export ', '')
  const values = new Map([['md-fold-marks', '0']])
  const localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  const configState = {}
  const { loadPrefs, savePrefs } = runInNewContext(stripTypeScriptTypes(code) + '\n;({ loadPrefs, savePrefs })', {
    localStorage, configState, loadDefaultFont: () => '', loadFavoriteFonts: () => [], paperPreference: () => 'system',
    columnWidths: [], defaultMeasure: 820,
  })
  configState.prefs = loadPrefs()
  assert.equal(configState.prefs.revealInlineMarks, false)
  assert.equal(configState.prefs.foldMarks, false)
  configState.prefs.revealInlineMarks = true
  savePrefs()
  assert.equal(loadPrefs().revealInlineMarks, true)
  assert.equal(loadPrefs().foldMarks, false)
  localStorage.getItem = () => { throw Error('disabled') }
  assert.equal(loadPrefs().revealInlineMarks, false)
})

test('选区浮条优先在上方，空间不足翻到末行下方，受分栏边界约束', () => {
  const toolsBar = { style: {}, hidden: true, offsetWidth: 360, offsetHeight: 40, showBlocks() {}, querySelectorAll: () => [] }
  const ta = {}, marks = []
  const context = {
    toolsBar, barFrame: 0, selection: {}, editorState: { activeBlock: 0, activeRaw: '正文', v: { metaAt: () => ({kind: 0}) } },
    proxy: { ta, ime: {} }, readOnly: false, hasEditorSelection: () => true, spanOrdered: () => null, canChangeBlock, KIND,
    slashMenu: {}, wikilinkMenu: {}, document: { activeElement: ta }, window: { innerWidth: 1200, innerHeight: 600 },
    scroller: { getBoundingClientRect: () => ({ left: 600, top: 60, right: 1180, bottom: 560 }) },
    overlay: { querySelectorAll: () => marks.map(r => ({ getBoundingClientRect: () => r })) },
  }
  const paint = runInNewContext(stripTypeScriptTypes(functionSource('editor/selection-tools', 'paintSelectionTools')) + '\npaintSelectionTools', context)
  marks.push({ left: 610, right: 650, top: 200, bottom: 220, width: 40 })
  paint()
  assert.deepEqual(toolsBar.style, { maxWidth: '572px', left: '604px', top: '154px' })
  marks[0] = { left: 1100, right: 1140, top: 65, bottom: 85, width: 40 }
  marks.push({ left: 610, right: 650, top: 91, bottom: 110, width: 40 })
  paint()
  assert.equal(toolsBar.style.left, '816px')
  assert.equal(toolsBar.style.top, '116px')
  marks.length = 0
  paint()
  assert.ok(toolsBar.hidden)
})

test('点入文字保持稳定，高级模式即时展开和还原，链接只在输入地址时展开', () => {
  const source = sourceFile('editor/caret.ts')
  const methods = source.slice(source.indexOf('let revealEl:'), source.indexOf('export function drawCaret'))
  const prefs = { revealInlineMarks: false, foldMarks: false }
  const element = {
    innerHTML: '目标', tagName: 'STRONG', isConnected: true, querySelectorAll: () => [],
    classList: { add() {}, remove() {} },
  }
  const state = { viewMode: 'wysiwyg', activeBlock: 0, activeRaw: '**目标**', caretRaw: 3, v: { nodeAt: () => ({}) } }
  const ime = { isComposing: false }
  const sync = runInNewContext(stripTypeScriptTypes(methods.replace('export ', '')) + '\nsyncInlineReveal', {
    configState: { prefs }, editorState: state, proxy: { ime }, imeHasOverlay: () => false,
    deepestSrcEl: () => element, srcRange: () => ({ s: 0, e: state.activeRaw.length }),
    isInlineMarkEl: () => true, projectVisible, replaceWithReveal: (el, raw) => { el.innerHTML = raw },
  })
  assert.equal(sync(), false)
  prefs.revealInlineMarks = true
  assert.equal(sync(), true)
  assert.equal(element.innerHTML, '**目标**')
  prefs.revealInlineMarks = false
  assert.equal(sync(), true)
  assert.equal(element.innerHTML, '目标')
  element.tagName = 'A'
  Object.assign(state, { activeRaw: '[目标](abc)', caretRaw: 2, viewMode: 'split' })
  assert.equal(sync(), false)
  state.caretRaw = 5
  assert.equal(sync(), true)
  assert.equal(element.innerHTML, '[目标](abc)')
  ime.isComposing = true
  assert.equal(sync(), true)
  assert.equal(element.innerHTML, '目标')
  prefs.revealInlineMarks = true
  assert.equal(sync(), false)
  ime.isComposing = false
  state.viewMode = 'source'
  assert.equal(sync(), false)
})
