import modules from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

// 运行真实键盘与导航代码，虚拟化块和代理框全部来自内存。
const data = source => 'data:text/javascript,' + encodeURIComponent(source)
const stubs = data(`
  export const { editorState, selection, proxy, sourceOf, activateBlock, queueNav, blockMeta,
    typingState, selectedCells, srcRange, rawToNorm, normToRaw, docState, handleSlashKey, handleWikilinkKey, drawCaret,
    enqueueTabEdit, doUndo, doRedo, readOnly, tid, KIND, invoke, applyEdit, syncSourceView,
    exitWholeSelection, copyMarkdown, copyRendered, cutSelection, replaceEditorText,
    hasEditorSelection, surround, smallSelection, moveBlock, isEnterKey, replaceSpan,
    handleTableTab, handleListTab, isTable, isHtmlTable, tableDataIndex, tableIndexAt,
    htmlTableInfos, tryListEnter, setPendingFromCommit, queueTyping, clearSpan,
    cur, placeInGap, continueAfterDiagram, pointToSource, caretRect, tableEmptyCellRect } = globalThis.fixture
`)
function resolve(id, ctx, next) {
  if (ctx.parentURL?.endsWith('/editor/keyboard.ts') || ctx.parentURL?.endsWith('/editor/navigation.ts')) {
    if (['./navigation', '../editing', '../caret-entry', '../editor-context', '../inline-edit'].includes(id))
      return next(id + '.ts', ctx)
    return { shortCircuit: true, url: stubs }
  }
  return next(id, ctx)
}
if (modules.registerHooks) modules.registerHooks({ resolve })
else modules.register(data(`const stubs = ${JSON.stringify(stubs)}; export ${resolve}`))
const blocks = ['前👩🏽‍💻', '中文𠀀', '🇨🇳后']
const selection = {}
const ta = { setSelectionRange(a,b) { this.selectionStart = a; this.selectionEnd = b } }
const editorState = { v: {
  metaAt: () => ({}), metaCount: () => blocks.length, ensureBlockVisible() {},
  nodeAt: i => i === editorState.activeBlock ? null : { getBoundingClientRect: () => ({ bottom: 40 }) },
} }
let pending
globalThis.fixture = {
  selection, editorState, proxy: { ta, ime: {} }, docState: {},
  continueAfterDiagram: () => false,
  sourceOf: i => blocks[i], blockMeta: () => ({ kind: 0 }), pointToSource: () => 1,
  activateBlock(i, src, raw) {
    Object.assign(editorState, { activeBlock: i, activeRaw: src, activeNorm: src, caretRaw: raw })
    ta.value = src
    ta.setSelectionRange(raw, raw)
  },
  queueNav: job => { pending = job() },
  handleSlashKey: () => false, handleWikilinkKey: () => false, isEnterKey: () => false,
  normToRaw: (_, n) => n, rawToNorm: (_, n) => n, drawCaret() {},
}
const { onKey } = await import('../src/editor/keyboard.ts')
for (const [direction, key, start, end, target, raw] of [
  ['backward', 'ArrowLeft', 0, 2, 0, 1],
  ['forward', 'ArrowRight', 1, 4, 2, 4],
  ['backward', 'ArrowUp', 1, 4, 0, 1],
]) {
  test(direction + ' ' + key + ' 跨段保留锚点并停在 emoji 边界', async () => {
    selection.spanSel = null
    fixture.activateBlock(1, blocks[1], start)
    ta.setSelectionRange(start, end)
    ta.selectionDirection = direction
    assert.equal(onKey({key, shiftKey: true}), true)
    await pending
    assert.deepEqual(selection.spanSel, {
      aBlock: 1, aRaw: direction === 'backward' ? end : start, fBlock: target, fRaw: raw,
    })
  })
}

test('反向选区在段内回缩和文首继续向左时保留原生选区', () => {
  for (const [block, key] of [[1, 'ArrowRight'], [0, 'ArrowLeft']]) {
    selection.spanSel = null
    fixture.activateBlock(block, blocks[block], 0)
    ta.setSelectionRange(0, 1)
    ta.selectionDirection = 'backward'
    onKey({ key, shiftKey: true })
    assert.equal(selection.spanSel, null)
    assert.equal(ta.selectionEnd, 1)
  }
})
