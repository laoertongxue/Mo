import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { functionSource, modules } from './sources.ts'
import { indentSelection } from '../src/editor/indent.ts'
import { tryListEnter } from '../src/list-enter.ts'
import { safeSuffixLength } from '../src/editing.ts'
import { isNoopEdit, burstMode } from '../src/edit-burst.ts'
import { editTail, enqueueTabEdit, editorState, selection } from '../src/editor/session.ts'

// 运行真实的列表入口、代理偏移换算和差分队列，只替代 UI 与单块 IPC。
const source = [
  modules('editor/list-input', 'editor/typing'),
  ...['diff', 'snapPair', 'unitWidth', 'normToRaw', 'rawToNorm', 'normalizeSource'].map(n => functionSource('proxy', n)),
  ...['applyListEnter', 'commitBlockValue'].map(n => functionSource('editor/keyboard', n)),
  functionSource('editor/tables', 'handleListTab'),
].join('\n').replace(/^import [^']*'[^']+';?/gm, '').replace(/^export /gm, '')

function fixture(body: string) {
  const tab = { id: 'list', caretRaw: 0 }
  const prefix = '前段😀\r\n\r\n', suffix = '\r\n\r\n后段'
  let doc = prefix + body + suffix
  const changes: { start: number; old: string; text: string }[] = []
  const ta = {
    value: body.replaceAll('\r\n', '\n'), selectionStart: 0, selectionEnd: 0, selectionDirection: 'forward',
    setSelectionRange(a: number, b: number, dir = 'forward') {
      Object.assign(this, { selectionStart: a, selectionEnd: b, selectionDirection: dir })
    },
  }
  const proxy = { ta, ime: {}, setValue(v: string, at: number) { ta.value = v; ta.setSelectionRange(at, at) } }
  Object.assign(editorState, { activeBlock: 1, activeRaw: body, activeNorm: ta.value, v: { metaCount: () => 3 } })
  selection.spanSel = null
  const noop = () => {}
  const api = runInNewContext(stripTypeScriptTypes(source) + `
    ;({ tab: shift => handleListTab(shift, indentActiveList), enter: applyListEnter,
        type: text => {
          const a = ta.selectionStart
          proxy.setValue(ta.value.slice(0, a) + text + ta.value.slice(ta.selectionEnd), a + text.length)
          queueTyping(ta.value, 0, 'input', a + text.length)
        } })`, {
    editorState, selection, enqueueTabEdit, editTail, indentSelection, tryListEnter, safeSuffixLength, burstMode,
    ta, proxy, performance, isNoopEdit, readOnly: false, KIND: { LIST: 7 }, srcModeOn: false, showDiag: false,
    takeMergeSeed: () => false, mergeOpenTabs: new Set(), cur: () => tab, tid: () => tab.id, docState: { curId: tab.id }, tabs: [tab],
    eolOf: (s: string) => s.includes('\r') ? '\r\n' : '\n', blockMeta: () => ({ u16_start: prefix.length, kind: 7 }),
    noteLatency: noop, refreshSlashMenu: noop, refreshWikilinkMenu: noop, drawCaret: noop, setPendingFromCommit: noop,
    clearSpan() { selection.spanSel = null },
    async invoke(cmd: string, { start, end, text, merge }: { start: number; end: number; text: string; merge: boolean }) {
      assert.equal(cmd, 'edit')
      assert.ok(start >= prefix.length && end <= doc.length - suffix.length)
      if (text.length > 1) assert.equal(merge, false)
      changes.push({ start, old: doc.slice(start, end), text })
      doc = doc.slice(0, start) + text + doc.slice(end)
      return { at: start - prefix.length + text.length }
    },
    applyEdit({ at }: { at: number }, _keep: boolean, _tab: string, expected: string) {
      const raw = doc.slice(prefix.length, -suffix.length)
      Object.assign(editorState, { activeRaw: raw, activeNorm: raw.replaceAll('\r\n', '\n'), caretRaw: at })
      if (ta.value === expected) proxy.setValue(ta.value, raw.slice(0, at).replaceAll('\r\n', '\n').length)
    },
  })
  return { ...api, ta, changes, text: () => doc.slice(prefix.length, -suffix.length) }
}

test('同块反向拖选经 CRLF 与 emoji 换算，实际队列返回后仍保留原选区', async () => {
  const body = '- 上\r\n- 甲😀\r\n- 乙\r\n  - 子\r\n- 后'
  const f = fixture(body)
  selection.spanSel = { aBlock: 1, aRaw: body.indexOf('乙') + 1, fBlock: 1, fRaw: body.indexOf('甲') }
  f.tab(false)
  await editorState.lastEdit
  assert.equal(f.text(), '- 上\r\n  - 甲😀\r\n  - 乙\r\n    - 子\r\n- 后')
  assert.equal(f.ta.selectionDirection, 'backward')
  assert.equal(f.ta.value.slice(f.ta.selectionStart, f.ta.selectionEnd), '甲😀\n  - 乙')
  assert.equal(editorState.caretRaw, f.text().indexOf('甲'))
  f.tab(true)
  await editorState.lastEdit
  assert.equal(f.text(), body)
  assert.equal(f.changes.length, 2)
})

test('三个缩进命令不等待 IPC，紧接键入与回车，撤销差分不会吃掉邻项', async () => {
  const body = '- 上\n  - 中\n- 甲😀乙\n- 后'
  const f = fixture(body)
  const at = body.indexOf('乙')
  f.ta.setSelectionRange(at, at)
  f.tab(false)
  f.tab(false)
  f.tab(true)
  f.type('补')
  f.enter(false)
  f.type('续')
  await editorState.lastEdit
  assert.equal(f.text(), '- 上\n  - 中\n  - 甲😀补\n  - 续乙\n- 后')
  assert.equal(f.ta.selectionStart, f.ta.value.indexOf('乙'))
  assert.equal(f.changes.length, 6)
  assert.equal(f.changes[2].old, '  - 甲😀')
  assert.equal(f.changes[2].text, '- 甲😀')
})

test('连按 Enter 逐层退出，随后一次输入替换空段占位', async () => {
  const body = '9) [X] 父\n   - [x] 子\n     - [ ] 末'
  const f = fixture(body)
  f.ta.setSelectionRange(body.length, body.length)
  for (let i = 0; i < 4; i++) assert.ok(f.enter(false))
  f.type('正文')
  await editorState.lastEdit
  assert.equal(f.text(), body + '\n\n正文')
})

test('父项移动后仍能在原位接写，历史区间末端避开隐藏的缩进和复选框', async () => {
  const body = '- 先\n- 甲乙\n  - [x] 子\n- 后'
  const f = fixture(body)
  const at = body.indexOf('乙')
  f.ta.setSelectionRange(at, at)
  f.tab(false)
  await editorState.lastEdit
  assert.equal(f.ta.selectionStart, f.ta.value.indexOf('乙'))
  assert.ok(f.changes[0].old.endsWith('[x] 子'))
  assert.ok(f.changes[0].text.endsWith('[x] 子'))
  f.type('中')
  await editorState.lastEdit
  assert.equal(f.text(), '- 先\n  - 甲中乙\n    - [x] 子\n- 后')
})
