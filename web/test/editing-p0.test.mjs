import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformWithOxc } from 'vite'
import * as editing from '../src/editing.ts'
import * as boundaries from '../src/caret-boundary.ts'
import * as entry from '../src/caret-entry.ts'
import * as burst from '../src/edit-burst.ts'
import { spanOrdered } from '../src/editor-context.ts'

// 只替代 DOM、块索引及 IPC。按真实队列执行按键、组字、差分和撤销请求。
const files = ['ime', 'proxy', 'editor/session', 'editor/block-source', 'editor/typing',
  'editor/navigation', 'editor/replace-selection', 'editor/history', 'editor/keyboard', 'editor/proxy-input']
const script = (await Promise.all(files.map(async name => {
  const src = readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8')
  return (await transformWithOxc(src.replace(/^import .*$/gm, '').replace(/^export /gm, ''), name + '.ts')).code
}))).join('\n')

function setup(source, block, at) {
  const noop = () => {}
  const ta = Object.assign(new EventTarget(), {
    setAttribute: noop, selectionDirection: 'none',
    setSelectionRange(start, end, direction = 'none') {
      Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction })
    },
  })
  const doc = Object.assign(new EventTarget(), { createElement: () => ta, activeElement: ta })
  const tab = { id: 'test' }
  const edits = [], undo = [], redo = []
  const blocks = () => [...source.matchAll(/[^\r\n]+(?:\r?\n(?!\r?\n)[^\r\n]+)*/g)]
  const metaAt = i => {
    const b = blocks()[i]
    return b && { u16_start: b.index, kind: b[0].startsWith('# ') ? 1 : 0 }
  }
  const v = { metaAt, nodeAt: () => null, metaCount: () => blocks().length, ensureBlockVisible: noop, scrollToBlock: noop }
  let nav
  const c = {
    ...editing, ...entry, ...boundaries, ...burst, spanOrdered, performance, document: doc,
    tabs: [tab], cur: () => tab, tid: () => c.docState.curId, docState: { curId: tab.id },
    KIND: { PARAGRAPH: 0 }, readOnly: false, editingSource: () => false, syncSourceView: noop,
    overlay: { appendChild: noop }, caretEl: { classList: { toggle: noop } }, overlayState: {}, toolsBar: {},
    showDiag: false, noteLatency: noop, setPendingFromCommit: noop, flushDeferredPatch: noop,
    refreshSlashMenu: noop, refreshWikilinkMenu: noop, drawCaret: noop, handleSlashKey: noop,
    handleWikilinkKey: noop, hasEditorSelection: () => !!c.selection.spanSel, surround: noop, smallSelection: noop,
    isTable: noop, isHtmlTable: noop, selectedCells: () => null,
    queueNav: job => { nav = (nav ?? Promise.resolve()).then(job) },
    clearSpan: () => { c.selection.spanSel = null },
    activateBlock(i, raw, caret, focus, keep) {
      if (!keep) c.clearSpan()
      Object.assign(c.editorState, { activeBlock: i, activeRaw: raw, activeNorm: c.normalizeSource(raw), caretRaw: caret })
      c.proxy.setValue(c.editorState.activeNorm, c.rawToNorm(raw, caret))
    },
    async invoke(cmd, args) {
      if (cmd === 'get_block_source') return blocks()[args.index]?.[0]
      const { start, end, text } = args
      let pos
      if (cmd === 'edit') {
        assert.ok(0 <= start && start <= end && end <= source.length, JSON.stringify(args))
        edits.push({ ...args })
        undo.push([source, end])
        redo.length = 0
        source = source.slice(0, start) + text + source.slice(end)
        pos = start + text.length
      } else {
        assert.ok(cmd === 'undo' || cmd === 'redo')
        const [from, to] = cmd === 'undo' ? [undo, redo] : [redo, undo]
        if (!from.length) return null
        to.push([source, metaAt(c.editorState.activeBlock).u16_start + c.editorState.caretRaw])
        ;[source, pos] = from.pop()
      }
      const i = blocks().findLastIndex(b => b.index <= pos)
      const b = blocks()[i]
      return { caret_block: i, caret_block_u16: b.index, caret_u16: pos - b.index, caret_source: b[0] }
    },
    applyEdit(out, keep, id, expect) {
      const raw = out.caret_source
      const caret = entry.clampCaretOffset(raw, 0, out.caret_u16)
      Object.assign(c.editorState, { activeBlock: out.caret_block, activeRaw: raw, activeNorm: c.normalizeSource(raw), caretRaw: caret })
      if (!c.proxy.ime.isComposing && (expect === undefined || ta.value === expect)) {
        c.proxy.setValue(c.normalizeSource(raw), c.rawToNorm(raw, caret))
        if (raw === '\u200b') ta.setSelectionRange(0, 1)
      }
    },
  }
  runInNewContext(script + `
    const replacement = { pendingCaret, queueCaretEdit, replaceSpan }
    let proxy
    function installProxy(h) { proxy = new Proxy(overlay, h) }
    wireProxy()
    Object.assign(globalThis, { proxy, selection, editorState, editTail })
  `, c)
  c.editorState.v = v
  c.activateBlock(block, blocks()[block][0], at)
  const fire = (type, props) => !ta.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), props))
  return {
    ...c, ta, edits, fire, text: () => source, key: (key, props) => fire('keydown', { key, ...props }),
    type(text) {
      const pos = ta.selectionStart + text.length
      ta.value = ta.value.slice(0, ta.selectionStart) + text + ta.value.slice(ta.selectionEnd)
      ta.setSelectionRange(pos, pos)
      fire('input', { data: text, inputType: 'insertText' })
    },
    async done() {
      await nav
      await c.editorState.lastEdit
      await c.editTail.get(tab.id)
    },
  }
}

test('中英混排的双向删除只取一个完整字素，相同字素由光标定址', async () => {
  for (const unit of ['👩🏽‍💻', '🇨🇳', 'e\u0301', '❤️', '𠀀', '1️⃣']) {
    for (const key of ['Delete', 'Backspace']) {
      const s = setup('汉A' + unit.repeat(2) + '尾', 0, 2 + (key === 'Delete' ? 0 : unit.length))
      assert.ok(s.key(key), key + unit)
      await s.done()
      assert.equal(s.text(), '汉A' + unit + '尾')
      assert.deepEqual([s.edits[0].start, s.edits[0].end, s.ta.selectionStart], [2, 2 + unit.length, 2])
      await s.doUndo()
      assert.equal(s.text(), '汉A' + unit.repeat(2) + '尾')
      await s.doRedo()
      assert.equal(s.text(), '汉A' + unit + '尾')
    }
  }
})

test('反向局部选区扩到字素边界，单字选删不并入前一次退格', async () => {
  const s = setup('甲👩🏽‍💻乙丙', 0, 1)
  s.ta.setSelectionRange(3, 6, 'backward')
  s.key('Delete')
  await s.done()
  assert.equal(s.text(), '甲乙丙')
  s.ta.setSelectionRange(1, 2, 'backward')
  s.key('Backspace')
  await s.done()
  assert.equal(s.text(), '甲丙')
  assert.equal(s.edits.at(-1).merge, false)
})

for (const key of ['Backspace', 'Delete']) {
  test(key + ' 快速连按先合 CRLF 段，再删接缝侧的字素，第三段不动', async () => {
    const left = '中A👩🏽‍💻', right = 'e\u0301乙'
    const back = key === 'Backspace'
    const s = setup(left + '\r\n\r\n' + right + '\r\n\r\n末', back ? 1 : 0, back ? 0 : left.length)
    assert.ok(s.key(key))
    assert.ok(s.key(key))
    await s.done()
    assert.equal(s.text(), (back ? '中A' + right : left + '乙') + '\r\n\r\n末')
    assert.equal(s.ta.selectionStart, back ? 2 : left.length)
    await s.doUndo()
    assert.equal(s.text(), left + right + '\r\n\r\n末')
    await s.doUndo()
    assert.equal(s.text(), left + '\r\n\r\n' + right + '\r\n\r\n末')
  })
}

test('段首退格后立即打字，仍在合并处插入', async () => {
  const s = setup('甲\n\n乙\n\n尾段', 1, 0)
  s.key('Backspace')
  s.type('X')
  s.type('Y')
  await s.done()
  assert.equal(s.text(), '甲XY乙\n\n尾段')
  assert.deepEqual(s.edits.map(e => [e.start, e.end, !!e.merge]), [[1, 3, false], [1, 1, true], [2, 2, true]])
})

test('跨段反选后无 keydown 的 emoji 输入替换整个范围，紧跟的字不漂移', async () => {
  const s = setup('甲A\n\n中间\n\nB乙', 0, 1)
  s.selection.spanSel = { aBlock: 2, aRaw: 1, fBlock: 0, fRaw: 1 }
  s.type('👩🏽‍💻')
  s.type('X')
  await s.done()
  assert.equal(s.text(), '甲👩🏽‍💻X乙')
})

test('Shift 跨段后反向收回原锚点，下一次输入不能被空选区吃掉', async () => {
  const s = setup('甲A\n\n🇨🇳乙', 0, 2)
  for (const key of ['ArrowRight', 'ArrowLeft']) {
    s.key(key, { shiftKey: true })
    await s.done()
  }
  assert.equal(s.selection.spanSel, null)
  assert.deepEqual([s.editorState.activeBlock, s.ta.selectionStart], [0, 2])
})

test('组字仅有 input 预编辑，取消不能把拼音写入，保留反选和重做', async () => {
  const s = setup('甲春天乙', 0, 1)
  s.type('X')
  await s.done()
  await s.doUndo()
  s.ta.setSelectionRange(1, 3, 'backward')
  s.fire('compositionstart', {})
  s.ta.value = '甲chun乙'
  s.ta.setSelectionRange(5, 5)
  s.fire('input', { data: 'chun', inputType: 'insertCompositionText', isComposing: true })
  assert.equal(s.key('Backspace'), false)
  s.fire('compositionend', { data: '' })
  await s.done()
  assert.equal(s.edits.length, 1)
  assert.deepEqual([s.ta.value, s.ta.selectionStart, s.ta.selectionEnd, s.ta.selectionDirection], ['甲春天乙', 1, 3, 'backward'])
  await s.doRedo()
  assert.equal(s.text(), '甲X春天乙')
})

test('撤销合段后立即插字，以还原的段和偏移为准。空栈也保留下一键', async () => {
  const s = setup('甲\n\n乙\n\n尾', 1, 0)
  s.key('Backspace')
  await s.done()
  s.key('z', { metaKey: true })
  s.type('X')
  await s.done()
  assert.equal(s.text(), '甲\n\nX乙\n\n尾')
  const empty = setup('甲😀乙', 0, 3)
  empty.key('z', { ctrlKey: true })
  empty.type('文')
  await empty.done()
  assert.equal(empty.text(), '甲😀文乙')
})

test('反向跨段 Delete 只移除实际选中的字素和段界，撤销重做原样恢复', async () => {
  const source = '前👩🏽‍💻\r\n\r\n中间\r\n\r\ne\u0301末'
  const s = setup(source, 0, 1)
  s.selection.spanSel = { aBlock: 2, aRaw: 1, fBlock: 0, fRaw: 3 }
  assert.ok(s.key('Delete'))
  await s.done()
  assert.equal(s.text(), '前末')
  assert.equal(s.ta.selectionStart, 1)
  assert.equal(s.edits.length, 1)
  await s.doUndo()
  assert.equal(s.text(), source)
  await s.doRedo()
  assert.equal(s.text(), '前末')
})

test('beforeinput 删除能独立生效，同按键的回声不会多删，组字期间不改文稿', async () => {
  const s = setup('甲e\u0301😀乙', 0, 3)
  const del = () => s.fire('beforeinput', { inputType: 'deleteContentBackward' })
  assert.ok(s.key('Backspace'))
  assert.ok(del())
  await s.done()
  assert.equal(s.text(), '甲😀乙')
  assert.equal(s.edits.length, 1)
  assert.ok(s.fire('beforeinput', { inputType: 'deleteContentForward' }))
  await s.done()
  assert.equal(s.text(), '甲乙')
  s.fire('compositionstart', {})
  assert.equal(del(), false)
  assert.equal(s.key('z', { metaKey: true }), false)
  s.fire('compositionend', { data: '' })
  await s.done()
  assert.equal(s.text(), '甲乙')
})

test('跨段组字延迟上屏，带 isComposing 的确认和随后的回声只替换一次', async () => {
  const s = setup('甲X\n\nY乙', 1, 1)
  s.selection.spanSel = { aBlock: 0, aRaw: 1, fBlock: 1, fRaw: 1 }
  s.fire('compositionstart', {})
  s.fire('compositionend', { data: '好' })
  s.ta.value = 'Y好乙'
  s.ta.setSelectionRange(2, 2)
  s.fire('input', { data: '好', inputType: 'insertCompositionText', isComposing: true })
  await s.done()
  assert.equal(s.text(), '甲好乙')
  s.fire('input', { data: '好', inputType: 'insertFromComposition' })
  await s.done()
  assert.equal(s.edits.length, 1)
})

test('进入组字的首个按键不应提前删选区，取消后仍可继续操作', async () => {
  const s = setup('甲X\n\nY乙', 1, 1)
  s.selection.spanSel = { aBlock: 0, aRaw: 1, fBlock: 1, fRaw: 1 }
  assert.equal(s.key('n', { isComposing: true, keyCode: 229 }), false)
  s.fire('compositionstart', {})
  s.fire('compositionend', { data: '' })
  await s.done()
  assert.equal(s.edits.length, 0)
  assert.ok(s.selection.spanSel)
})

test('组字末键退格的延迟 beforeinput 不能误删原文，下一次独立退格仍有效', async () => {
  const s = setup('甲😀乙', 0, 3)
  s.fire('compositionstart', {})
  s.fire('compositionupdate', { data: 'n' })
  assert.equal(s.key('Backspace'), false)
  s.fire('compositionend', { data: '' })
  assert.ok(s.fire('beforeinput', { inputType: 'deleteContentBackward' }))
  await s.done()
  assert.equal(s.text(), '甲😀乙')
  s.key('Backspace')
  await s.done()
  assert.equal(s.text(), '甲乙')
})

test('连续 Enter 和退格恢复分段前正文，不能留下单个软换行', async () => {
  const s = setup('前😀末', 0, 3)
  s.key('Enter')
  s.key('Backspace')
  await s.done()
  assert.equal(s.text(), '前😀末')
  assert.equal(s.ta.selectionStart, 3)
})

test('正向选区光标跟随活动端，CRLF 按源码计算，反向仍在左侧', () => {
  const s = setup('甲\r\n👩🏽‍💻乙', 0, 0)
  for (const dir of ['forward', 'backward']) {
    s.ta.setSelectionRange(1, 9, dir)
    s.document.dispatchEvent(new Event('selectionchange'))
    assert.equal(s.editorState.caretRaw, dir === 'forward' ? 10 : 1)
  }
})

test('标题与普通段落之间不做隐式合并，修饰键保持原处理路径', async () => {
  const s = setup('# 标题\n\n正文', 1, 0)
  assert.equal(s.key('Backspace'), false)
  assert.equal(s.key('Delete', { altKey: true }), false)
  await s.done()
  assert.equal(s.edits.length, 0)
})

for (const confirm of [true, false]) {
  test('合段回包发生在组字中途，' + (confirm ? '确认只插入新字' : '取消恢复合段后的代理框'), async () => {
    const s = setup('前😀\n\n乙\n\n尾', 1, 0)
    s.key('Backspace')
    s.fire('compositionstart', {})
    s.ta.value = 'xin乙'
    s.fire('compositionupdate', { data: 'xin' })
    await s.done()
    assert.equal(s.ta.value, 'xin乙')
    assert.equal(s.text(), '前😀乙\n\n尾')
    if (confirm) {
      s.ta.value = '新乙'
      s.ta.setSelectionRange(1, 1)
    }
    s.fire('compositionend', { data: confirm ? '新' : '' })
    await s.done()
    const expected = confirm ? '前😀新乙' : '前😀乙'
    assert.equal(s.text(), expected + '\n\n尾')
    assert.equal(s.ta.value, expected)
    assert.equal(s.ta.selectionStart, confirm ? 4 : 3)
    assert.equal(s.edits.length, confirm ? 2 : 1)
  })
}

test('跨段选择回缩到原生选区后再回到同段锚点，首键能正常输入', async () => {
  const s = setup('甲A\n\n🇨🇳乙', 0, 1)
  s.ta.setSelectionRange(1, 2, 'forward')
  for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowLeft']) {
    s.key(key, { shiftKey: true })
    await s.done()
  }
  assert.equal(s.selection.spanSel, null)
  s.type('X')
  await s.done()
  assert.equal(s.text(), '甲XA\n\n🇨🇳乙')
})

test('合段两侧组成同一个字素时，光标在组合字素末尾', async () => {
  const s = setup('前e\n\n\u0301尾', 0, 2)
  s.key('Delete')
  await s.done()
  assert.equal(s.ta.selectionStart, 3)
  s.key('Backspace')
  await s.done()
  assert.equal(s.text(), '前尾')
})

test('原生光标从两侧进入组合字素时沿移动方向贴边，反向选区完整覆盖', () => {
  const s = setup('甲👩🏽‍💻乙', 0, 1)
  for (const end of [8, 1]) {
    s.ta.setSelectionRange(4, 4)
    s.document.dispatchEvent(new Event('selectionchange'))
    assert.deepEqual([s.ta.selectionStart, s.ta.selectionEnd, s.editorState.caretRaw], [end, end, end])
  }
  s.ta.setSelectionRange(3, 6, 'backward')
  s.document.dispatchEvent(new Event('selectionchange'))
  assert.deepEqual([s.ta.selectionStart, s.ta.selectionEnd, s.ta.selectionDirection], [1, 8, 'backward'])
})

test('段尾 Enter 后退格删除刚插入的空段，不遗留空行，不误认原稿零宽空格', async () => {
  for (const immediate of [true, false]) {
    const s = setup('正文\n\n尾', 0, 2)
    s.key('Enter')
    if (!immediate) await s.done()
    s.key('Backspace')
    await s.done()
    assert.equal(s.text(), '正文\n\n尾')
    assert.equal(s.ta.selectionStart, 2)
  }
  const literal = setup('正文\n\n\u200b\n\n尾', 1, 0)
  literal.ta.setSelectionRange(0, 1)
  literal.key('Backspace')
  await literal.done()
  assert.equal(literal.text(), '正文\n\n\n\n尾')
})
