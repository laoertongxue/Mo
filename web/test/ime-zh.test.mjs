import assert from 'node:assert/strict'
import { transformWithOxc } from 'vite'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { safeSuffixLength } from '../src/editing.ts'

// 在内存里连接真实的代理框、组字守卫和编辑器事件，截获文稿写入。
const code = (await Promise.all(['ime', 'proxy', 'editor/proxy-input'].map(async file => {
  const src = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8')
  return (await transformWithOxc(src.replace(/^import .*$/gm, '').replace(/^export /gm, ''), file + '.ts')).code
}))).join('\n')

function setup(span = false, rewrite = false) {
  const ta = Object.assign(new EventTarget(), {
    value: '😀春天。', selectionStart: 2, selectionEnd: 4, selectionDirection: 'backward',
    setAttribute() {},
    setSelectionRange(start, end, direction) {
      Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction })
    },
  })
  const edits = []
  const noop = () => {}
  const selection = { spanSel: span }
  const proxy = runInNewContext(code + '\nlet proxy; function installProxy(h) { proxy = new Proxy(overlay, h) } wireProxy(); proxy', {
    document: Object.assign(new EventTarget(), { createElement: () => ta }), overlay: { appendChild: noop },
    safeSuffixLength, selection, selectedCells: () => null, editorState: { activeRaw: ta.value }, overlayState: {}, toolsBar: {},
    caretEl: { classList: { toggle: noop } }, drawCaret: noop, flushDeferredPatch: noop,
    setPendingFromCommit: noop, refreshSlashMenu: noop, refreshWikilinkMenu: noop, performance, queueMicrotask,
    clearSpan: () => { selection.spanSel = false },
    replaceSpan: text => {
      edits.push(['span', text])
      selection.spanSel = false
      if (rewrite) proxy.setValue(text, text.length)
    },
    queueTyping: (value, _, reason) => edits.push([reason, value]),
  })
  const fire = (type, data = '', inputType = '') => ta.dispatchEvent(Object.assign(new Event(type), { data, inputType }))
  fire('compositionstart')
  fire('compositionupdate', 'chun')
  return { ta, fire, edits, selection }
}

test('跨微任务的多次回声只提交一次，保留下一键', async () => {
  const { ta, fire, edits } = setup()
  ta.value = '😀春雨。'
  fire('compositionend', '春雨')
  await Promise.resolve()
  fire('input', '春雨', 'insertFromComposition')
  fire('input', '春雨', 'insertText')
  ta.value = '😀春雨A。'
  fire('input', 'A', 'insertText')
  assert.deepEqual(edits, [['ime-confirm', '😀春雨。'], ['input', '😀春雨A。']])
})

test('取消时恢复被预编辑删除的反向选区，不写入文稿', async () => {
  const { ta, fire, edits, selection } = setup(true)
  ta.value = '😀。'
  ta.setSelectionRange(2, 2, 'none')
  fire('compositionend')
  await Promise.resolve()
  fire('input', '', 'deleteCompositionText')
  assert.deepEqual(edits, [])
  assert.equal(selection.spanSel, true)
  assert.deepEqual([ta.value, ta.selectionStart, ta.selectionEnd, ta.selectionDirection], ['😀春天。', 2, 4, 'backward'])
})

test('跨段替换保留与原选区相同的首尾', () => {
  const { ta, fire, edits } = setup(true)
  ta.value = '😀春雨天。'
  fire('compositionend', '春雨天')
  assert.deepEqual(edits, [['span', '春雨天']])
})

test('延迟写入的 insertText 仍按组字确认替换跨段选区', async () => {
  const { ta, fire, edits } = setup(true)
  fire('compositionend', '夏日')
  await Promise.resolve()
  ta.value = '😀夏日。'
  fire('input', '夏日', 'insertText')
  fire('input', '夏日', 'insertFromComposition')
  assert.deepEqual(edits, [['span', '夏日']])
})

test('选区替换同步回写代理框后不重复提交', () => {
  const { ta, fire, edits } = setup(true, true)
  ta.value = '😀春雨。'
  fire('compositionend', '春雨')
  fire('input', '春雨', 'insertFromComposition')
  assert.deepEqual(edits, [['span', '春雨']])
})

test('连续两轮确认同一个字，重复结束事件不再写入', () => {
  const { ta, fire, edits } = setup()
  ta.value = '😀好。'
  ta.setSelectionRange(3, 3, 'none')
  fire('compositionend', '好')
  fire('compositionend', '好')
  fire('compositionstart')
  ta.value = '😀好好。'
  fire('compositionend', '好')
  assert.deepEqual(edits, [['ime-confirm', '😀好。'], ['ime-confirm', '😀好好。']])
})

test('取消残留拼音时保留原文，随后普通键入仍生效', () => {
  const { ta, fire, edits } = setup()
  ta.value = '😀chun。'
  fire('input', 'chun', 'insertCompositionText')
  fire('compositionend')
  assert.equal(ta.value, '😀春天。')
  ta.value = '😀A。'
  fire('input', 'A', 'insertText')
  assert.deepEqual(edits, [['input', '😀A。']])
})

test('Esc 前先发空更新也不得提交残留拼音，保留选区并可继续上屏', () => {
  const { ta, fire, edits } = setup()
  ta.value = '😀chun。'
  ta.setSelectionRange(6, 6)
  fire('compositionupdate', '')
  fire('compositionend')
  fire('input', '', 'deleteCompositionText')
  assert.deepEqual([ta.value, ta.selectionStart, ta.selectionEnd, ta.selectionDirection], ['😀春天。', 2, 4, 'backward'])
  assert.deepEqual(edits, [])
  fire('compositionstart')
  fire('compositionupdate', 'xin')
  ta.value = '😀新。'
  fire('compositionend', '新')
  fire('input', '新', 'insertFromComposition')
  assert.deepEqual(edits, [['ime-confirm', '😀新。']])
})
