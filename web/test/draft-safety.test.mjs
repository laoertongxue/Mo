import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { draftKeyFor, draftKeyForPath, pickReusableUntitledTab } from '../src/draft-key.ts'

const empty = () => ({ id: 't1', rev: 0, dirty: false, blocks: [], path: '' })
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
function setup(entry, current = entry, overrides = {}) {
  const tab = empty()
  const calls = [], errors = []
  const node = () => ({
    isConnected: true, children: [], replaceChildren() { this.children = [] },
    prepend(child) { this.children.unshift(child) },
    append(...items) { this.children.push(...items) }, appendChild(item) { this.append(item) }, setAttribute() {},
  })
  const host = node()
  const deps = {
    forgetPosition() {}, updateTitle() {}, updateCrumb() {}, updateDirtyUI() {}, renderTabBar() {},
    editorState: { viewMode: 'wysiwyg' }, proxy: { ta: { focus() {} } },
    document: { getElementById: () => host, createElement: node, body: {} },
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
    ...overrides,
  }
  const api = Function(...Object.keys(deps), body + '\nreturn {openUntitledDraft, fillWelcomeRecent}')(...Object.values(deps))
  return { ...api, calls, tab, errors, host, deps }
}
const pathDraft = { key: 'p123', path: '/synthetic/missing.md', mtime_ms: 1, title: 'missing.md' }
const clearGroup = host => host.children.find(e => e.className === 'welcome-list-head').children[1].onclick()
test('clear only includes inactive readable drafts and rechecks after confirmation', async () => {
  const tabs = [{ ...empty(), path: '/active' }]
  const entries = [pathDraft, { ...pathDraft, key: 'p11', path: '/active' },
    { ...pathDraft, key: 'p12', path: '/error', error: 'unavailable' },
    { ...pathDraft, key: 'p13', path: '/opened' }]
  const moved = []
  let question
  const s = setup(null, null, {
    tabs,
    askInApp: async text => {
      question = text
      tabs.push({ ...empty(), path: '/opened' })
      return true
    },
    invoke: async (cmd, data) => {
      if (cmd === 'list_untitled_drafts') return entries.filter(e => !moved.includes(e.key))
      assert.equal(cmd, 'trash_draft')
      moved.push(data.entry.key)
    },
  })
  await s.fillWelcomeRecent()
  clearGroup(s.host)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(question, /2 份.*保留/)
  assert.deepEqual(moved, ['p123'])
  assert.match(s.host.children[0].textContent, /1 份未移动/)
  assert.equal(s.host.inert, false)
})
test('recent clear covers hidden rows, rolls back on failed save and keeps paths added during confirmation', async () => {
  const paths = Array.from({length: 8}, (_, n) => '/synthetic/' + n + '.md')
  const settings = { recent: [...paths] }
  let mode = 'cancel', closed = 0, saves = 0, question
  const s = setup(null, null, {
    configState: { prefs: { recordRecent: true }, settings },
    askInApp: async text => {
      question = text
      if (mode === 'race') settings.recent.unshift('new.md')
      return mode !== 'cancel'
    },
    clearClosedTabs() { closed++ },
    sessionStorage: { removeItem() {} },
    invoke: async cmd => {
      if (cmd === 'list_untitled_drafts') return []
      if (cmd === 'refresh_app_menu') return
      assert.equal(cmd, 'save_settings')
      saves++
      if (mode === 'fail') throw Error('disk full')
    },
  })
  await s.fillWelcomeRecent()
  assert.equal(s.host.children.length, 6)
  await clearGroup(s.host)
  assert.match(question, /8 条/)
  assert.equal(saves, 0)
  mode = 'fail'
  await clearGroup(s.host)
  assert.deepEqual(settings.recent, paths)
  assert.match(s.host.children[0].textContent, /disk full/)
  mode = 'race'
  await clearGroup(s.host)
  assert.deepEqual(settings.recent, ['new.md', ...paths])
  assert.equal(saves, 1)
  assert.equal(closed, 0)
  mode = 'success'
  await clearGroup(s.host)
  assert.deepEqual(settings.recent, [])
  assert.equal(saves, 2)
  assert.equal(closed, 1)
})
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

test('草稿恢复带回未落盘标题，不占用刚命名的空标签', async () => {
  const entry = { key: 'untitled-recovered', path: '', title: '项目复盘', mtime_ms: 10 }
  const s = setup(entry)
  const named = { ...empty(), id:'named', draftTitle:'正在准备' }
  s.deps.tabs.push(named)
  await s.openUntitledDraft(entry)
  assert.deepEqual(s.errors, [])
  assert.equal(s.tab.draftTitle, '项目复盘')
  assert.equal(s.tab.text, 'synthetic')
  assert.equal(named.draftTitle, '正在准备')
  assert.equal(named.dirty, false)
})

test('只有标题的草稿从首页恢复，正文相同时仍应有关闭保护和输入焦点', async () => {
  const entry = { key: 'untitled-empty', title: '周会纪要', path: '', mtime_ms: 25 }
  let title, focused = false
  const s = setup(entry,entry,{
    invoke: async () => ({ ...entry, text: '' }),
    applyDocumentText() {},
    updateTitle() { title = s.tab.draftTitle },
    proxy: { ta: { focus() { focused = true } } },
  })
  await s.openUntitledDraft(entry)
  assert.deepEqual(s.errors, [])
  assert.equal(title, '周会纪要')
  assert.ok(focused && s.tab.dirty && s.deps.docState.dirty)
  assert.equal(s.tab.rev, 1)
  assert.equal(s.tab.protectedRevision, s.tab.rev)
})
