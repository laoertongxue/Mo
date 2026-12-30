import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformWithOxc } from 'vite'
import { spanOrdered } from '../src/editor-context.ts'
import { safeSuffixLength } from '../src/editing.ts'
import { clampCaretOffset } from '../src/caret-entry.ts'
import * as boundaries from '../src/caret-boundary.ts'
import * as burst from '../src/edit-burst.ts'

// 执行真实代理、历史队列和落地补丁。内存 IPC 只按 UTF-16 范围回放普通段落。
const files = ['ime', 'proxy', 'editor/session', 'editor/block-source', 'editor/typing',
  'editor/composition', 'editor/patch', 'editor/replace-selection', 'editor/history', 'editor/proxy-input']
const script = (await Promise.all(files.map(async name => {
  const src = readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8')
  return (await transformWithOxc(src.replace(/^import .*$/gm, '').replace(/^export /gm, ''), name + '.ts')).code
}))).join('\n')

const original = '序😀\r\n\r\n甲同\r\n\r\n中间\r\n\r\n同乙\r\n\r\n尾'
const expected = text => '序😀\r\n\r\n甲' + text + '乙\r\n\r\n尾'
function fixture(backward) {
  const noop = () => {}
  const ta = Object.assign(new EventTarget(), {
    setAttribute: noop, style: {},
    setSelectionRange(selectionStart, selectionEnd, selectionDirection = 'none') {
      Object.assign(this, { selectionStart, selectionEnd, selectionDirection })
    },
  })
  let source = original
  const blocks = () => [...source.matchAll(/[^\r\n]+/g)]
  // 全量补丁在组字结束前不可见。此时第三段还不在视图块表中。
  const index = () => blocks().map(b => ({ kind: 0, u16_start: b.index }))
  let visible = index()
  const position = offset => {
    const lines = blocks()
    const i = lines.findLastIndex(line => line.index <= offset)
    const b = lines[i]
    return { caret_block: i, caret_source: b[0], caret_block_u16: b.index, caret_u16: offset - b.index }
  }
  const undo = [], redo = []
  async function invoke(cmd, args) {
    if (cmd === 'get_block_source') return blocks()[args.index]?.[0]
    let edit, range
    if (cmd === 'edit') {
      assert.ok(0 <= args.start && args.start <= args.end && args.end <= source.length)
      edit = { ...args, before: source }
      redo.length = 0
    } else if (cmd === 'undo') {
      edit = undo.pop()
      if (!edit) return null
      redo.push(edit)
      source = edit.before
      const { start, end, selectionBackward: reverse } = edit
      if (reverse !== undefined) {
        const a = position(reverse ? end : start), f = position(reverse ? start : end)
        range = { start, end, aBlock: a.caret_block, aRaw: a.caret_u16, fBlock: f.caret_block, fRaw: f.caret_u16 }
      }
    } else {
      assert.equal(cmd, 'redo')
      edit = redo.pop()
      if (!edit) return null
    }
    if (cmd !== 'undo') {
      undo.push(edit)
      source = source.slice(0, edit.start) + edit.text + source.slice(edit.end)
    }
    const pos = cmd === 'undo' ? (edit.selectionBackward ? edit.start : edit.end) : edit.start + edit.text.length
    return { ...position(pos), restored_selection: range, full: true, block_count: blocks().length, meta: index() }
  }
  const tab = { id: 'test', rev: 0, dirty: true }
  const c = {
    ...burst, ...boundaries, safeSuffixLength, clampCaretOffset, spanOrdered, performance, queueMicrotask, invoke,
    tabs: [tab], cur: () => tab, docState: { curId: tab.id, dirty: true }, tid: () => tab.id, editingSource: () => false,
    document: Object.assign(new EventTarget(), { createElement: () => ta, activeElement: ta }),
    overlay: { appendChild: noop }, caretEl: { classList: { toggle: noop, remove: noop } },
    preeditText: { data:'', get length() { return this.data.length } },
    preeditEl: { classList: { remove: noop } }, toolsBar: {}, overlayState: {},
    srcMode: {}, statusState: {}, KIND: { PARAGRAPH: 0 }, readOnly: false, selectedImg: null, typewriterMode: false,
    selectedCells: () => null,
    clearSpan: () => { c.selection.spanSel = null },
    clearInlineReveal: noop, applyFocusMark: noop, requestAnimationFrame: noop, scheduleDrawCaret: noop,
    updateTitle: noop, updateDirtyUI: noop, scheduleDocInfo: noop, scheduleIdle: noop, scheduleMathBar: noop,
    drawCaret: noop, drawSpan: noop, syncSourceView: noop, noteLatency: noop, showDiag: false,
    refreshSlashMenu: noop, refreshWikilinkMenu: noop,
  }
  runInNewContext(script + `
    let proxy
    function installProxy(h) { proxy = new Proxy(overlay, h) }
    wireProxy()
    Object.assign(globalThis, { proxy, selection, editorState })
  `, c)
  const focus = backward ? 1 : 3
  const span = { aBlock: 4 - focus, fBlock: focus, aRaw: 1, fRaw: 1 }
  const raw = blocks()[focus][0]
  Object.assign(c.editorState, {
    activeBlock: focus, activeRaw: raw, activeNorm: raw, caretRaw: 1,
    v: { whenSettled: async () => {}, metaCount: () => visible.length, setBlocks: meta => { visible = meta },
      nodeAt: () => true, metaAt: i => visible[i] },
  })
  c.proxy.setValue(raw, 1)
  c.selection.spanSel = span
  const fire = (type, data, inputType) => ta.dispatchEvent(Object.assign(new Event(type), { data, inputType }))
  const type = text => {
    const at = ta.selectionStart
    ta.value = ta.value.slice(0, at) + text + ta.value.slice(ta.selectionEnd)
    ta.setSelectionRange(at + text.length, at + text.length)
    fire('input', text, 'insertText')
  }
  return { ...c, span, ta, fire, type, read: () => source, settle: () => c.editorState.lastEdit }
}

for (const reverse of [true, false]) {
  for (const action of ['确认同字', '延迟上屏', '取消后粘贴']) {
    test(`撤销跨段替换在组字期间返回，${action}，反选=${reverse}`, async () => {
      const s = fixture(reverse)
      s.type('同')
      await s.settle()
      assert.equal(s.read(), expected('同'))
      const undoing = s.doUndo()
      s.fire('compositionstart', '')
      if (action !== '延迟上屏') {
        s.fire('compositionupdate', 'tong')
        s.ta.value = '甲同tong乙'
        s.ta.setSelectionRange(6, 6)
      }
      await undoing
      assert.equal(s.read(), original)
      assert.equal(s.editorState.v.metaCount(), 3)
      assert.equal(s.ta.value, action === '延迟上屏' ? '甲同乙' : '甲同tong乙')
      if (action !== '取消后粘贴') {
        if (action === '延迟上屏') {
          s.fire('compositionend', '同')
          assert.deepEqual({ ...s.selection.spanSel }, s.span)
          s.ta.value = reverse ? '甲同同' : '同同乙'
          s.ta.setSelectionRange(2, 2)
        } else {
          s.ta.value = '甲同同乙'
          s.ta.setSelectionRange(3, 3)
          s.fire('compositionend', '同')
        }
        assert.equal(s.editorState.v.metaCount(), 5)
        s.fire('input', '同', 'insertFromComposition')
        s.type('A')
        await s.settle()
        assert.equal(s.read(), expected('同A'))
        assert.equal(s.ta.selectionStart, 3)
        await s.doUndo()
        assert.equal(s.read(), expected('同'))
      } else {
        s.fire('compositionupdate', '')
        s.fire('compositionend', '')
        assert.equal(s.editorState.v.metaCount(), 5)
        assert.deepEqual({ ...s.selection.spanSel }, s.span)
        await s.replaceSpan('同贴同')
        await s.settle()
        assert.equal(s.read(), expected('同贴同'))
      }
      await s.doUndo()
      assert.equal(s.read(), original)
      assert.deepEqual({ ...s.selection.spanSel }, s.span)
    })
  }

  test(`连续撤销和重做之间的下一键落在重做后的光标，反选=${reverse}`, async () => {
    const s = fixture(reverse)
    s.type('同')
    await s.settle()
    const undoing = s.doUndo()
    const redoing = s.doRedo()
    await undoing
    s.type('同')
    await redoing
    await s.settle()
    assert.equal(s.read(), expected('同同'))
    assert.equal(s.ta.selectionStart, 3)
  })
}
