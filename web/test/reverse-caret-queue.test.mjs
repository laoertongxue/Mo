import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformWithOxc } from 'vite'
import { clampCaretOffset } from '../src/caret-entry.ts'
import { spanOrdered } from '../src/editor-context.ts'
import * as editing from '../src/editing.ts'
import * as boundaries from '../src/caret-boundary.ts'
import * as burst from '../src/edit-burst.ts'

// 运行代理事件、编辑队列、历史和 applyEdit。文稿只在内存中，模拟普通段落和 Rust 的选区回包。
const files = ['ime', 'proxy', 'editor/session', 'editor/block-source', 'editor/typing', 'editor/patch',
  'editor/replace-selection', 'editor/history', 'editor/proxy-input']
const script = (await Promise.all(files.map(async file => {
  const src = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8')
  return (await transformWithOxc(src.replace(/^import .*$/gm, '').replace(/^export /gm, ''), file + '.ts')).code
}))).join('\n')

const original = '甲A\r\n\r\n中间😀\r\n\r\nB乙'
function editor(backward, raw = original, inset = 1) {
  const noop = () => {}
  const ta = Object.assign(new EventTarget(), {
    setAttribute: noop, focus: noop, value: '',
    setSelectionRange(selectionStart, selectionEnd, selectionDirection = 'none') {
      Object.assign(this, { selectionStart, selectionEnd, selectionDirection })
    },
  })
  const tab = { id: 'scratch', rev: 0, dirty: true }
  const undo = [], redo = [], edits = []
  const blocks = () => [...raw.matchAll(/[^\r\n]+/g)]
  const point = pos => {
    const list = blocks()
    const block = list.findLastIndex(b => b.index <= pos)
    const b = list[block]
    return { block, offset: pos - (b?.index ?? 0), start: b?.index ?? 0, src: b?.[0] ?? '' }
  }
  const span = (start, end, reverse) => {
    const a = point(reverse ? end : start), f = point(reverse ? start : end)
    return { aBlock: a.block, aRaw: a.offset, fBlock: f.block, fRaw: f.offset }
  }
  const v = {
    whenSettled: async () => {}, metaCount: () => blocks().length,
    metaAt(i) {
      const b = blocks()[i]
      return b && { kind: 0, u16_start: b.index }
    },
    nodeAt: () => ({}), shiftU16: noop, spliceBlocks: noop, patchBlocks: noop,
  }
  const c = {
    ...editing, ...boundaries, ...burst, spanOrdered, clampCaretOffset, performance, queueMicrotask,
    document: Object.assign(new EventTarget(), { createElement: () => ta, activeElement: ta }),
    tabs: [tab], cur: () => tab, tid: () => tab.id, docState: { curId: tab.id, dirty: true },
    KIND: { PARAGRAPH: 0 }, readOnly: false, editingSource: () => false, syncSourceView: noop,
    selectedCells: () => null,
    overlay: { appendChild: noop }, caretEl: { classList: { toggle: noop } }, overlayState: {}, toolsBar: {},
    statusState: {}, srcMode: {}, selectedImg: null, typewriterMode: false, welcomeState: {}, showDiag: false,
    clearSpan: () => { c.selection.spanSel = null }, noteLatency: noop, clearInlineReveal: noop,
    applyFocusMark: noop, scheduleIdle: noop, scheduleDocInfo: noop, scheduleDrawCaret: noop,
    updateDirtyUI: noop, scheduleMathBar: noop, requestAnimationFrame: noop, clearImeOverlay: noop,
    setPendingFromCommit: noop, flushDeferredPatch: () => { c.overlayState.deferredPatch = null },
    refreshSlashMenu: noop, refreshWikilinkMenu: noop, drawCaret: noop, drawSpan: noop,
    async invoke(cmd, args) {
      if (cmd === 'get_block_source') return blocks()[args.index]?.[0]
      const before = raw
      let pos, restored_selection
      if (cmd === 'edit') {
        const { start, end, selectionBackward } = args
        assert.ok(start >= 0 && end >= start && end <= raw.length)
        const text = args.text.replace(/\r?\n/g, '\r\n')
        edits.push({ ...args })
        raw = raw.slice(0, start) + text + raw.slice(end)
        pos = start + text.length
        undo.push({ before, after: raw, start, end, pos, selectionBackward })
        redo.length = 0
      } else if (cmd === 'undo') {
        const frame = undo.pop()
        if (!frame) return null
        redo.push(frame)
        const { start, end, selectionBackward } = frame
        raw = frame.before
        pos = selectionBackward ? start : end
        if (selectionBackward != null) restored_selection = { ...span(start, end, selectionBackward), start, end }
      } else {
        assert.equal(cmd, 'redo')
        const frame = redo.pop()
        if (!frame) return null
        undo.push(frame)
        raw = frame.after
        pos = frame.pos
      }
      const p = point(pos)
      return { caret_block: p.block, caret_block_u16: p.start, caret_u16: p.offset, caret_source: p.src,
        restored_selection, block_count: blocks().length, u16_delta: raw.length - before.length }
    },
  }
  runInNewContext(script + `
    let proxy
    function installProxy(h) { proxy = new Proxy(overlay, h) }
    wireProxy()
    Object.assign(globalThis, { proxy, editorState, selection, editTail })
  `, c)
  const initial = span(inset, raw.length - inset, backward)
  const focus = blocks()[initial.fBlock][0]
  Object.assign(c.editorState, { v, activeBlock: initial.fBlock, activeNorm: focus, activeRaw: focus, caretRaw: initial.fRaw })
  c.proxy.setValue(focus, initial.fRaw)
  c.selection.spanSel = initial
  const fire = (type, data, inputType) => ta.dispatchEvent(Object.assign(new Event(type), { data, inputType }))
  function put(text, start = ta.selectionStart, end = ta.selectionEnd) {
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end)
    ta.setSelectionRange(start + text.length, start + text.length)
  }
  async function done() {
    await c.editorState.lastEdit
    await c.editTail.get(tab.id)
  }
  return {
    ...c, initial, edits, ta, fire, put, done, text: () => raw,
    input(text, kind = 'insertText') {
      fire('beforeinput', text, kind)
      put(text)
      fire('input', text, kind)
    },
    async replace(text) { await c.replaceSpan(text); await done() },
  }
}

for (const backward of [true, false]) {
  const direction = backward ? '反向' : '正向'
  test(direction + '跨段撤销，粘贴已排队，回包之间的下一键只能插在粘贴后', async () => {
    const s = editor(backward)
    await s.replace('旧')
    const undoing = s.doUndo()
    s.input('同😀同', 'insertFromPaste')
    await undoing
    s.input('X')
    await s.done()
    assert.equal(s.text(), '甲同😀同X乙')
    assert.equal(s.ta.selectionStart, 6)
    assert.equal(s.selection.spanSel, null)
    await s.doUndo()
    await s.doUndo()
    assert.equal(s.text(), original)
    assert.deepEqual({ ...s.selection.spanSel }, s.initial)
    await s.doRedo()
    await s.doRedo()
    assert.equal(s.text(), '甲同😀同X乙')
    assert.equal(s.selection.spanSel, null)
  })

  test(direction + '连续撤销重做，末次回包之前输入只用最终光标', async () => {
    const s = editor(backward)
    await s.replace('新')
    const undoing = s.doUndo()
    const redoing = s.doRedo()
    await undoing
    s.input('新')
    await redoing
    await s.done()
    assert.equal(s.text(), '甲新新乙')
    assert.equal(s.ta.selectionStart, 3)
    assert.equal(s.selection.spanSel, null)
  })

  test(direction + '跨段全删为空后，撤销和粘贴无间隔', async () => {
    const s = editor(backward, original, 0)
    await s.replace('')
    assert.equal(s.text(), '')
    const undoing = s.doUndo()
    s.input('贴', 'insertFromPaste')
    await undoing
    await s.done()
    assert.equal(s.text(), '贴')
    assert.equal(s.selection.spanSel, null)
    await s.doUndo()
    assert.deepEqual({ ...s.selection.spanSel }, s.initial)
  })
}

test('连续两次撤销，第二次空栈仍保留第一笔恢复的反向范围', async () => {
  const s = editor(true)
  await s.replace('改')
  await Promise.all([s.doUndo(), s.doUndo()])
  assert.deepEqual({ ...s.selection.spanSel }, s.initial)
  await s.replace('贴')
  assert.equal(s.text(), '甲贴乙')
})

test('空文稿重做栈为空时，下一键照常输入', async () => {
  const s = editor(false, original, 0)
  await s.replace('')
  const redo = s.doRedo()
  s.input('A')
  await redo
  await s.done()
  assert.equal(s.text(), 'A')
})

for (const backward of [true, false]) {
  const direction = backward ? '反向' : '正向'
  for (const action of ['确认', '取消', '延迟上屏']) {
    test(direction + '跨段撤销回包在组字中途，' + action + '后保留方向及重复字边界', async () => {
      const s = editor(backward)
      await s.replace('旧')
      const undo = s.doUndo()
      const at = s.ta.selectionStart
      s.fire('compositionstart', '')
      if (action !== '延迟上屏') {
        s.put('yi')
        s.fire('compositionupdate', 'yi')
      }
      await undo
      assert.equal(s.text(), original)
      assert.equal(s.ta.value, action === '延迟上屏' ? '甲旧乙' : '甲旧yi乙')
      if (action === '取消') {
        s.fire('compositionupdate', '')
        s.fire('compositionend', '')
        await s.done()
        assert.equal(s.text(), original)
        assert.deepEqual({ ...s.selection.spanSel }, s.initial)
        assert.equal(s.ta.selectionStart, 1)
        await s.doRedo()
        assert.equal(s.text(), '甲旧乙')
        return
      }
      if (action === '确认') s.put('乙', at, at + 2)
      s.fire('compositionend', '乙')
      if (action === '延迟上屏') s.put('乙')
      s.fire('input', '乙', 'insertFromComposition')
      s.input('A')
      await s.done()
      assert.equal(s.text(), '甲乙A乙')
      assert.equal(s.ta.selectionStart, 3)
      assert.equal(s.selection.spanSel, null)
      assert.deepEqual(s.edits.slice(1).map(e => [e.text, e.selectionBackward]), [['乙', backward], ['A', undefined]])
      await s.doUndo()
      await s.doUndo()
      assert.deepEqual({ ...s.selection.spanSel }, s.initial)
    })
  }

  test(direction + '撤销、粘贴、组字确认穿插，粘贴尚未回包时只追加新字', async () => {
    const s = editor(backward)
    await s.replace('旧')
    const undo = s.doUndo()
    s.input('贴', 'insertFromPaste')
    const at = s.ta.selectionStart
    s.fire('compositionstart', '')
    s.put('hao')
    s.fire('compositionupdate', 'hao')
    await undo
    s.put('好', at, at + 3)
    s.fire('compositionend', '好')
    s.input('B')
    await s.done()
    assert.equal(s.text(), '甲贴好B乙')
    assert.equal(s.ta.selectionStart, 4)
    assert.equal(s.selection.spanSel, null)
  })

  test(direction + '跨段撤销已完成，再粘贴重复边缘字符并立即中英混输', async () => {
    const s = editor(backward)
    await s.replace('旧')
    await s.doUndo()
    assert.deepEqual({ ...s.selection.spanSel }, s.initial)
    void s.replaceSpan('乙乙')
    s.input('乙')
    s.input('X')
    await s.done()
    assert.equal(s.text(), '甲乙乙乙X乙')
    assert.equal(s.ta.selectionStart, 5)
    assert.deepEqual(s.edits.map(e => e.text), ['旧', '乙乙', '乙', 'X'])
  })
}

test('连按撤销到空栈，组字确认不能带回旧段首尾', async () => {
  const s = editor(true)
  await s.replace('旧')
  const both = Promise.all([s.doUndo(), s.doUndo()])
  s.fire('compositionstart', '')
  s.put('hao')
  s.fire('compositionupdate', 'hao')
  await both
  assert.equal(s.ta.value, '甲旧hao乙')
  s.put('好', 2, 5)
  s.fire('compositionend', '好')
  s.input('X')
  await s.done()
  assert.equal(s.text(), '甲好X乙')
  assert.equal(s.ta.selectionStart, 3)
})
