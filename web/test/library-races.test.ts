import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { functionSource, sourceFile } from './sources.ts'

const code = stripTypeScriptTypes([
  functionSource('editor/completion', 'invalidateWikiNotes'),
  functionSource('editor/completion', 'ensureWikiNotes'),
  functionSource('editor/completion', 'refreshWikilinkMenu'),
  functionSource('library/notes', 'createLibraryNote'),
  functionSource('library/notes', 'refreshLibrary'),
  functionSource('library/notes', 'pickNotesRoot'),
  functionSource('library/notes', 'applyDocTags'),
  functionSource('documents/history', 'applyDocumentText'),
  functionSource('editor/session', 'enqueueTabEdit'),
  functionSource('library/search', 'cancelVaultSearch'),
  functionSource('library/search', 'searchVault'),
].join('\n'))

function setup() {
  const a = { id: 'a', path: 'A.md', rev: 7 }
  const noop = () => {}
  const hits = { rows: [] as string[], replaceChildren() { this.rows = [] },
    appendChild(el: any) { this.rows.push(el.textContent) } }
  const status = { textContent: '', replaceChildren() { this.textContent = '' } }
  const ctx: any = {
    a, hits, status, active: a, cur: () => ctx.active, docState: { docPath: a.path, curId: a.id },
    configState: { settings: { notes_root: 'A' } }, completion: { wikiGen: 0, menuGen: 0, wikiRoot: '', wikiNotesCache: [], wikiNotesAt: 0 },
    wikilinkMenu: { hide: noop, show: (_, match) => ctx.shown.push(match.query) }, shown: [],
    editorState: { activeBlock: -1 }, readOnly: false, proxy: { ime: {} }, slashMenu: {},
    tid: () => ctx.a.id, insideInlineCode: () => false, detectWikilink: query => ({ query }),
    filterWikiNotes: notes => notes, scroller: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    library: {
      setRoot: (path, mode) => { ctx.root = [path, mode] },
      setNotes: notes => { ctx.notes = notes }, setActive: path => { ctx.path = path },
      setNotice: text => { ctx.notice = text }, findByPath: () => ({ starred: true }),
    },
    pickerGen: 0, selectedGen: 0, pendingSavedRoot: undefined, rootSave: Promise.resolve(),
    refreshLibraryGen: 0, requestedRoot: '', vaultGen: 0, editInflight: 0, editTail: new Map(),
    updateCrumb: () => { ctx.crumb = ctx.configState.notesRootCanon }, refreshFileFilter: noop,
    document: { getElementById: id => ({ 'vault-hits': hits, 'vault-status': status })[id], createElement: () => ({}) },
    renderStats: noop, srcModeOn: false, applyEdit: () => a.rev++,
    tagsToFrontMatter: (text, tags) => tags.join(',') + text,
  }
  runInNewContext(code, ctx)
  return ctx
}

test('late canonical path or failed scan cannot change the new vault', async () => {
  for (const phase of ['canonical_path', 'list_notes']) {
    const c = setup()
    const late = Promise.withResolvers()
    const entered = Promise.withResolvers()
    c.invoke = async (cmd, arg) => {
      if (c.configState.settings.notes_root === 'A' && cmd === phase) {
        entered.resolve()
        return late.promise
      }
      return cmd === 'canonical_path' ? arg.path : { notes: ['B.md'] }
    }
    const first = c.refreshLibrary()
    await entered.promise
    assert.equal(c.root, undefined)
    c.configState.settings.notes_root = 'B'
    c.docState.docPath = 'B.md'
    await c.refreshLibrary()
    c.completion.wikiNotesAt = 42
    if (phase === 'canonical_path') late.resolve('A')
    else late.reject(Error('A'))
    await first
    assert.deepEqual(c.root, ['B', 'vault'])
    assert.equal(c.crumb, 'B')
    assert.equal(c.configState.notesRootCanon, 'B')
    assert.equal(c.path, 'B.md')
    assert.deepEqual(c.notes, ['B.md'])
    assert.equal(c.notice, '')
    assert.equal(c.completion.wikiNotesAt, 42)
  }
})

test('switch, rename, revision change or queued input aborts tags before writing', async () => {
  for (const change of [
    c => { c.active = { ...c.a, id: 'b' } },
    c => { c.docState.docPath = 'B.md' },
    c => { c.a.path = 'B.md' },
    c => { c.a.rev++ },
    c => { void c.enqueueTabEdit('a', async () => {}) },
  ]) {
    const c = setup()
    const calls: string[] = []
    c.invoke = async cmd => { calls.push(cmd); change(c); return 'body' }
    await assert.rejects(c.applyDocTags('A.md', ['tag']), /文档/)
    assert.deepEqual(calls, ['get_document_text'])
  }
})

test('tags use one queued snapshot and propagate index failure', async () => {
  const c = setup()
  const calls: string[] = []
  c.invoke = async (cmd, arg) => {
    calls.push(cmd)
    assert.ok(c.editTail.has('a'))
    if (cmd === 'set_note_meta') {
      assert.equal(arg.path, 'A.md')
      assert.equal(arg.starred, true)
      throw Error('index')
    }
    assert.equal(arg.tab, 'a')
    return 'body'
  }
  await assert.rejects(c.applyDocTags('A.md', ['tag']), /索引更新失败.*index/)
  assert.equal(c.a.fullRaw, 'tagbody')
  assert.deepEqual(calls, ['get_document_text', 'edit', 'set_note_meta'])
})

test('input cancellation clears rendered hits and invalidates pending success and error', async () => {
  const c = setup()
  assert.match(sourceFile('library/sidebar.ts'), /input.addEventListener\('input', cancelVaultSearch\)/)
  const late = Promise.withResolvers()
  c.invoke = (_, { query }) => query === 'A' ? late.promise : [{ path: 'b.md', preview: 'B' }]
  const old = c.searchVault('A')
  await c.searchVault('B')
  late.resolve([{ path: 'a.md', preview: 'A' }])
  await old
  assert.deepEqual(c.hits.rows, ['b.md · B'])
  assert.match(c.status.textContent, /整个笔记库正文「B」/)
  c.cancelVaultSearch()
  assert.deepEqual(c.hits.rows, [])
  assert.equal(c.status.textContent, '')
  const failed = Promise.withResolvers()
  c.invoke = () => failed.promise
  const pending = c.searchVault('A')
  c.cancelVaultSearch()
  failed.reject(Error('late'))
  await pending
  assert.equal(c.status.textContent, '')
})

test('switch to folder mode clears prior vault hits and ignores pending ones', async () => {
  const c = setup()
  c.invoke = async () => [{ path: 'a.md', preview: 'old' }]
  await c.searchVault('old')
  assert.equal(c.hits.rows.length, 1)
  const late = Promise.withResolvers()
  c.invoke = () => late.promise
  const pending = c.searchVault('later')
  c.configState.settings.notes_root = ''
  c.requestedRoot = 'A'
  c.docState.docPath = '/folder/new.md'
  c.invoke = async () => ({ notes: ['new.md'] })
  await c.refreshLibrary()
  late.resolve([{ path: 'a.md', preview: 'late' }])
  await pending
  assert.deepEqual(c.root, ['/folder', 'folder'])
  assert.deepEqual(c.hits.rows, [])
  assert.equal(c.status.textContent, '')
})

test('switch after edit dispatch cannot redirect metadata', async () => {
  const c = setup()
  const calls: string[] = []
  c.invoke = async cmd => {
    calls.push(cmd)
    if (cmd === 'edit') c.docState.docPath = 'B.md'
    return 'body'
  }
  await assert.rejects(c.applyDocTags('A.md', ['tag']), /原文档/)
  assert.deepEqual(calls, ['get_document_text', 'edit'])
})

test('overlapping picker saves commit the latest successfully persisted root', async () => {
  for (const fail of [false, true]) {
    const c = setup()
    c.configState.prefs = {}
    c.reportFailure = msg => { c.failure = msg }
    const paths = ['X', 'Y']
    const started = Promise.withResolvers()
    const firstSave = Promise.withResolvers()
    c.invoke = async (cmd, arg) => {
      if (cmd === 'pick_notes_root') return paths.shift()
      if (cmd === 'save_settings') {
        if (arg.settings.notes_root === 'X') {
          started.resolve()
          return firstSave.promise
        }
        if (fail) throw Error('failed')
      }
      if (cmd === 'canonical_path') return arg.path
      if (cmd === 'list_notes') return { notes: [c.configState.settings.notes_root] }
    }
    const first = c.pickNotesRoot()
    await started.promise
    const second = c.pickNotesRoot()
    firstSave.resolve()
    await Promise.all([first, second])
    const saved = fail ? 'X' : 'Y'
    assert.deepEqual(c.root, [saved, 'vault'])
    assert.deepEqual(c.notes, [saved])
    assert.equal(Boolean(c.failure), fail)
  }
})

test('late wiki success or failure cannot update another vault cache or reopen its menu', async () => {
  for (const fail of [false, true]) {
    const c = setup()
    const late = Promise.withResolvers()
    const roots: string[] = []
    c.invoke = async (cmd, arg) => {
      if (cmd === 'canonical_path') return arg.path
      assert.equal(cmd, 'list_notes')
      roots.push(arg.expectedRoot)
      return arg.expectedRoot === 'A' ? late.promise : { notes: [{ path: 'B/new.md' }] }
    }
    const old = c.refreshWikilinkMenu('old', 3)
    c.configState.settings.notes_root = 'B'
    await c.refreshLibrary()
    await c.refreshWikilinkMenu('new', 3)
    const stamp = c.completion.wikiNotesAt
    if (fail) late.reject(Error('old'))
    else late.resolve({ notes: [{ path: 'A/old.md' }] })
    await old
    assert.deepEqual(c.shown, ['new'])
    assert.equal((await c.ensureWikiNotes())[0].path, 'B/new.md')
    assert.equal(c.completion.wikiNotesAt, stamp)
    assert.deepEqual(roots, ['A', 'B', 'B'])
  }
})

test('same-root invalidation rejects previous generation and cache never crosses roots', async () => {
  const c = setup()
  const late = Promise.withResolvers()
  c.invoke = () => late.promise
  const old = c.ensureWikiNotes()
  c.invalidateWikiNotes('A')
  c.invoke = async (_, { expectedRoot }) => ({ notes: [{ path: expectedRoot + '/new.md' }] })
  await c.ensureWikiNotes()
  late.resolve({ notes: [{ path: 'A/old.md' }] })
  assert.equal((await old).length, 0)
  assert.equal((await c.ensureWikiNotes())[0].path, 'A/new.md')
  c.configState.settings.notes_root = 'B'
  assert.equal((await c.ensureWikiNotes())[0].path, 'B/new.md')
})

test('new note button and receipt identify canonical vault and created file', async () => {
  const c = setup()
  const button = { setAttribute(key, value) { this[key] = value } }
  c.document.getElementById = id => id === 'shelf-new' ? button : null
  c.openDoc = async () => {}
  c.invoke = async cmd => ({ create_note: '/vault/new.md', canonical_path: '/vault/', list_notes: { notes: [] } })[cmd]
  c.renderStats = text => { c.message = text }
  await c.createLibraryNote()
  assert.match(button.title, /\/vault/)
  assert.equal(button.title, button['aria-label'])
  assert.match(c.message, /\/vault\/new.md/)
})

test('background index keeps open order and releases queue on failure', async () => {
  const first = Promise.withResolvers()
  const calls: string[] = []
  const ctx: any = {
    openTail: Promise.resolve(),
    openInOrder(path: string) {
      calls.push(path)
      return path === 'A' ? first.promise : Promise.resolve(path)
    },
  }
  runInNewContext(stripTypeScriptTypes(functionSource('documents/open', 'openDoc')), ctx)
  const a = ctx.openDoc('A', true)
  const b = ctx.openDoc('B', true)
  await Promise.resolve()
  assert.deepEqual(calls, ['A'])
  first.reject(new Error('cannot read A'))
  await assert.rejects(a, /cannot read A/)
  assert.equal(await b, 'B')
  assert.deepEqual(calls, ['A', 'B'])
})
