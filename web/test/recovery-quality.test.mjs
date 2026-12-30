import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

// Run the document controllers without a window, filesystem writes or Tauri.
function controller(name, deps, api) {
  const source = readFileSync(new URL('../src/documents/' + name + '.ts', import.meta.url), 'utf8')
  const body = stripTypeScriptTypes(source)
    .replace(/^import\s*\{[^}]*\}\s*from\s*'[^']+';?/gm, '')
    .replace(/^export /gm, '')
  return Function(...Object.keys(deps), body + '\nreturn {' + api + '}')(...Object.values(deps))
}

function setup() {
  const t = { id: 'a', path: 'a.md', rev: 1, dirty: true, savedAt: 0 }
  const calls = []
  const deps = {
    splitInputBurst: () => {}, tabs: [t], docState: { curId: 'a' }, cur: () => t, editTail: new Map(),
    lazyPanel: factory => ({ get: factory }), enqueueTabEdit: (_, job) => job(),
    draftKeyFor: tab => tab.path, queueDraft: (_, job) => job(),
    documentAlert: (_, kind, message, retry) => { deps.retry = retry },
    invoke: async (cmd, args) => { calls.push([cmd, args]); return deps.reply(cmd) },
    reply: () => { throw Error('offline') },
  }
  return { t, deps, calls, ...controller('save', deps, 'saveTab, doSaveAs') }
}

test('retry preserves the downloaded version and original tab', async () => {
  const { t, deps, calls, saveTab } = setup()
  assert.equal(await saveTab(t, false, 'remote'), false)
  deps.docState.curId = 'b'
  await deps.retry()
  assert.deepEqual(calls[1], calls[0])
  assert.equal(t.dirty, true)
})

for (const action of ['saveTab', 'doSaveAs']) {
  test(action + ' retry cannot write a renamed target', async () => {
    const state = setup()
    await state[action](state.t)
    state.t.path = 'new.md'
    await state.deps.retry()
    assert.equal(state.calls.length, 1)
  })
  test(action + ' stops if closed while awaiting edits', async () => {
    const state = setup()
    const saving = state[action](state.t)
    state.deps.tabs.pop()
    assert.equal(await saving, false)
    assert.equal(state.calls.length, 0)
  })
}

test('history read cannot overwrite a newer revision', async () => {
  const { t, deps, calls } = setup()
  deps.reply = cmd => {
    if (cmd === 'history_read') { t.rev++; return 'old' }
    return 'current'
  }
  const history = controller('history', deps, 'restoreHistoryVersion')
  await assert.rejects(history.restoreHistoryVersion(t.path, 'v1'), /变化/)
  assert.equal(calls.length, 1)
})

test('draft read retry stays bound to its original key', async () => {
  const { t, deps, calls } = setup()
  t.dirty = false
  const drafts = controller('drafts', deps, 'maybeOfferDraft')
  await drafts.maybeOfferDraft(t)
  t.path = 'new.md'
  await deps.retry()
  assert.equal(calls.length, 1)
})

test('late Save As result cannot replace a changed path', async () => {
  const { t, deps, doSaveAs } = setup()
  deps.reply = () => { t.path = 'new.md'; return { path: 'late.md' } }
  assert.equal(await doSaveAs(t), false)
  assert.equal(t.path, 'new.md')
  assert.equal(t.dirty, true)
})

test('switch during saved block read cannot activate it in another editor', async () => {
  const { t, deps } = setup()
  const activated = []
  deps.editorState = { activeBlock: 0, caretRaw: 0, v: { setBlocks() {}, whenSettled() {} } }
  deps.activateBlock = (...args) => activated.push(args)
  deps.reply = cmd => {
    if (cmd === 'doc_meta') return { blocks: [], block_count: 1 }
    deps.docState.curId = 'b'
    return 'original'
  }
  await controller('save', deps, 'resyncAfterScrub').resyncAfterScrub(t)
  assert.deepEqual(activated, [])
})

test('failed history read can be retried as one undoable edit', async () => {
  const { t, deps, calls } = setup()
  const applied = []
  Object.assign(deps, {
    applyEdit: (...args) => applied.push(args), srcModeOn: false,
    updateDocInfo() {}, renderStats() {},
  })
  const { restoreHistoryVersion } = controller('history', deps, 'restoreHistoryVersion')
  await assert.rejects(restoreHistoryVersion(t.path, 'v1'), /offline/)
  deps.reply = cmd => ({ history_read: 'old', get_document_text: 'current', edit: 'result' })[cmd]
  await restoreHistoryVersion(t.path, 'v1')
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'edit'), [
    ['edit', { tab: 'a', start: 0, end: 7, snapshotSource: 'current', text: 'old' }],
  ])
  assert.deepEqual(applied, [['result', false, 'a']])
  assert.equal(t.fullRaw, 'old')
})
