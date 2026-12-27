import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { draftKeyFor, draftKeyForPath, pickReusableUntitledTab } from '../src/draft-key.ts'

const empty = () => ({ id: 't1', dirty: false, blocks: [], path: '' })
test('recycled tab ids are isolated and a bound path wins over stale overrides', async () => {
  const tab = empty()
  const key = draftKeyFor(tab)
  assert.match(key, /^untitled-[0-9a-f]{32}$/)
  assert.equal(draftKeyFor(tab), key)
  const restart = await import('../src/draft-key.ts?restart')
  assert.notEqual(restart.draftKeyFor(empty()), key)
  assert.equal(draftKeyFor({ ...tab, path: '/new', draftKeyOverride: 'untitled-t1' }), draftKeyForPath('/new'))
})

// Execute the real controller against memory-only UI and IPC doubles.
const body = stripTypeScriptTypes(readFileSync(new URL('../src/documents/recent.ts', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '').replace(/^export /gm, '')
function setup(entry, current = entry) {
  const tab = empty()
  const calls = [], errors = []
  const node = () => ({
    children: [], replaceChildren() { this.children = [] },
    append(...items) { this.children.push(...items) }, appendChild(item) { this.append(item) }, setAttribute() {},
  })
  const host = node()
  const deps = {
    document: { getElementById: () => host, createElement: node },
    configState: { prefs: { recordRecent: false } },
    tabs: [], docState: { curId: 't1' }, draftKeyFor, pickReusableUntitledTab,
    gotoTab: async id => { deps.docState.curId = id }, createEmptyTab: async () => { deps.tabs.push(tab); return { tab } },
    invoke: async cmd => {
      calls.push(cmd)
      if (cmd === 'list_untitled_drafts') return [entry]
      assert.equal(cmd, 'read_draft')
      return { ...current, text: 'synthetic', newer: false }
    },
    reportFailure: msg => errors.push(msg), draftProtectedAt: new Map(), editTail: new Map(),
    queueDraft: (_, fn) => fn(), enqueueTabEdit: (_, fn) => fn(),
    applyDocumentText: (t, text, _, valid) => {
      assert.ok(valid())
      t.text = text
      t.dirty = true
    },
    scheduleIdle() {}, updateWelcome() {},
  }
  const api = Function(...Object.keys(deps), body + '\nreturn {openUntitledDraft, fillWelcomeRecent}')(...Object.values(deps))
  return { ...api, calls, tab, errors, host, deps }
}
const pathDraft = { key: 'p123', path: '/synthetic/missing.md', mtime_ms: 1, title: 'missing.md' }
test('welcome offers older named draft without recent files and restores a detached copy', async () => {
  const s = setup(pathDraft)
  await s.fillWelcomeRecent()
  assert.ok(s.host.children[1].children[0].title.includes(pathDraft.path))
  await s.openUntitledDraft(pathDraft)
  assert.deepEqual(s.errors, [])
  assert.equal(s.tab.text, 'synthetic')
  assert.equal(s.tab.path, '')
  assert.match(draftKeyFor(s.tab), /^untitled-/)
  assert.deepEqual(s.calls, ['list_untitled_drafts', 'read_draft'])
})
for (const key of ['untitled-t1', 'p123']) {
  test('only a legacy untitled key may be reused ' + key, async () => {
    const entry = { ...pathDraft, key, path: '' }
    const s = setup(entry)
    await s.openUntitledDraft(entry)
    assert.equal(s.tab.text, 'synthetic')
    assert.equal(draftKeyFor(s.tab) === key, key.startsWith('untitled-'))
  })
}
for (const change of [{ path: '/other' }, { mtime_ms: 2 }]) {
  test('stale list rejects ' + JSON.stringify(change), async () => {
    const s = setup(pathDraft, { ...pathDraft, ...change })
    await s.openUntitledDraft(pathDraft)
    assert.match(s.errors[0], /已变化/)
    assert.equal(s.deps.tabs.length, 0)
  })
}
test('switching tabs during creation does not redirect recovery', async () => {
  const s = setup(pathDraft)
  const other = { ...empty(), id: 't2', dirty: true, text: 'keep' }
  const push = s.deps.tabs.push.bind(s.deps.tabs)
  s.deps.tabs.push = tab => {
    s.deps.docState.curId = other.id
    return push(tab, other)
  }
  await s.openUntitledDraft(pathDraft)
  assert.equal(other.text, 'keep')
  assert.equal(s.tab.text, 'synthetic')
})
