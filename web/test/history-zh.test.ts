import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
import * as session from '../src/editor/session.ts'
import { burstMode, isNoopEdit } from '../src/edit-burst.ts'
import { safeSuffixLength } from '../src/editing.ts'

const { enqueueTabEdit, mergeOpenTabs, seedTabHistory, takeMergeSeed } = session

test('甲的排队输入不能取走乙切回后的首笔标记', async () => {
  mergeOpenTabs.add('乙')
  seedTabHistory('甲')
  const flags: boolean[] = []
  const type = async () => { flags.push(takeMergeSeed()) }
  const old = enqueueTabEdit('甲', type)
  seedTabHistory('乙')
  await old
  await enqueueTabEdit('乙', type)
  await enqueueTabEdit('乙', type)
  assert.deepEqual(flags, [false, true, false])
})

test('甲首笔尚未落地就切走再回来，旧笔与新笔分帧', async () => {
  seedTabHistory('甲')
  const flags: boolean[] = []
  const type = async () => { flags.push(takeMergeSeed()); mergeOpenTabs.add('甲') }
  const old = enqueueTabEdit('甲', type)
  seedTabHistory('乙')
  seedTabHistory('甲')
  await old
  await enqueueTabEdit('甲', async () => {}) // 同文输入未发出编辑
  await enqueueTabEdit('甲', type)
  await enqueueTabEdit('甲', type)
  assert.deepEqual(flags, [false, true, false])
})

test('分栏中文替换按 CRLF 原文提交，左栏光标按 LF 移动', async () => {
  const noop = () => {}
  const tab = { id: '丙', fullRaw: '首\r\n旧稿末' }
  const srcMode = { selectionStart: 4, selectionEnd: 5, selectionDirection: 'backward',
    setSelectionRange(start, end, direction) { Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction }) } }
  const calls: any[] = []
  const ctx: any = {
    tabs: [tab], docState: {curId: tab.id}, editorState: {activeRaw: '旧稿末', caretRaw: 0},
    blockMeta: () => ({u16_start: 3}), eolOf: () => '\r\n', srcModeOn: true, srcMode,
    document: {activeElement: null}, sourceState: {}, performance, safeSuffixLength,
    takeMergeSeed, mergeOpenTabs, burstMode, isNoopEdit, editTimings: [], showDiag: false,
    invoke: async (_, args) => calls.push(args), applyEdit: noop, noteLatency: noop,
    refreshSlashMenu: noop, refreshWikilinkMenu: noop,
  }
  const code = ['normalizeSource','diff','snapPair','normToRaw','rawToNorm','unitWidth']
    .map(name => functionSource('proxy', name)).concat(functionSource('editor/typing','commitInput'))
  runInNewContext(stripTypeScriptTypes(code.join('\n')), ctx)
  seedTabHistory(tab.id)
  await enqueueTabEdit(tab.id, () => ctx.commitInput(tab.id, 0, false, '新末', 0, 'ime-confirm'))
  assert.deepEqual({...calls[0]}, {tab: tab.id, start: 3, end: 5, text: '新', merge: false, mergeSeed: false})
  assert.equal(tab.fullRaw, '首\r\n新末')
  assert.deepEqual([srcMode.selectionStart, srcMode.selectionEnd, srcMode.selectionDirection], [3,4,'backward'])
})

test('孤立回车与换行一样切断输入合并', () => {
  assert.equal(burstMode('input', '甲', { start: 1, end: 1, text: '\r' }), 'off')
  assert.equal(burstMode('input', '甲\r', { start: 1, end: 2, text: '' }), 'off')
})

for (const action of ['undo', 'redo']) {
  test(`空栈 ${action} 返回时保留源码框里尚未提交的中文`, async () => {
    const tab = '丁'
    const srcMode = { value: '原文', setSelectionRange() {} }
    const calls: string[] = []
    const ctx: any = {
      srcMode, srcModeOn: true, sourceState: {}, editorState: {}, readOnly: false,
      proxy: {ime: {}}, docState: {curId: tab}, tid: () => tab, tabs: [{id: tab}],
      enqueueTabEdit, invoke: async (cmd: string) => {
        calls.push(cmd)
        if (cmd === 'get_document_text') return '原文'
        srcMode.value = '原文新增'
        return null
      },
    }
    const code = [functionSource('editor/history', 'replayHistory'),
      functionSource('editor/source', 'loadSourceBytes'), functionSource('editor/source', 'readSourceText'), functionSource('editor/source', 'syncSourceView'), functionSource('proxy','normalizeSource')]
    runInNewContext(stripTypeScriptTypes(code.join('\n')), ctx)
    await ctx.replayHistory(action)
    assert.equal(srcMode.value, '原文新增')
    assert.deepEqual(calls, [action])
  })
}

test('中文替换撤销与重做依次回放，扩展汉字和 CRLF 后的光标按 UTF-16 还原', async () => {
  const tab = { id: '戊', fullRaw: '首\r\n𠀀新' }
  const before = '首\r\n𠀀旧稿'
  const after = tab.fullRaw
  let raw = after
  const positions: number[] = []
  const srcMode = { value: '首\n𠀀新', setSelectionRange(at: number) { this.selectionStart = at }, selectionStart: 5 }
  const ctx: any = {
    srcMode, srcModeOn: true, sourceState: {}, editorState: {}, readOnly: false,
    proxy: {ime: {}}, docState: {curId: tab.id}, tid: () => tab.id, tabs: [tab],
    editingSource: () => true, blockMeta: () => ({u16_start: 3}),
    applyEdit: (_, keep, id) => { assert.equal(id, tab.id); assert.equal(keep, false) },
    enqueueTabEdit, invoke: async (cmd: string, args) => {
      assert.equal(args.tab, tab.id)
      if (cmd === 'get_document_text') return raw
      raw = cmd === 'undo' ? before : after
      return {caret_block: 1, caret_u16: raw.length - 3}
    },
  }
  const code = [functionSource('editor/history', 'replayHistory'),
    functionSource('editor/source', 'loadSourceBytes'), functionSource('editor/source', 'readSourceText'), functionSource('editor/source', 'syncSourceView'),
    ...['normalizeSource','rawToNorm','unitWidth'].map(name => functionSource('proxy', name))]
  runInNewContext(stripTypeScriptTypes(code.join('\n')), ctx)
  for (const [action, expected] of [['undo', before], ['redo', after]]) {
    await ctx.replayHistory(action)
    assert.equal(tab.fullRaw, expected)
    assert.equal(srcMode.value, expected.replace('\r\n', '\n'))
    positions.push(srcMode.selectionStart)
  }
  assert.deepEqual(positions, [6,5])
})

test('停顿后第一次续写切开撤销组，后续连打仍合并', () => {
  const id = '长文停顿'
  mergeOpenTabs.add(id)
  seedTabHistory(id)
  takeMergeSeed()
  session.editorState.historyVisit!.lastInput = performance.now() - 3000
  assert.equal(takeMergeSeed(), true)
  assert.equal(takeMergeSeed(), false)
})
