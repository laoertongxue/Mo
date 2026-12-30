import test from 'node:test'
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { functionSource } from './sources.ts'
import { canClose, markSaved } from '../src/save-state.ts'

function setup() {
  const tabs = ['a','b'].map(id => ({ id, path: id + '.md', dirty: true, rev: 1 }))
  const calls = [], messages = [], alerts = new Set()
  const docState = { curId: 'a' }
  const editTail = new Map()
  const noop = () => {}
  const deps = {
    splitInputBurst: noop, rememberPosition: noop, forgetPosition: noop,
    tabs, docState, editTail, canClose, markSaved, statusState: {}, configState: {settings:{sync:{}}},
    cur: () => tabs.find(t => t.id === docState.curId),
    gotoTab: async id => { docState.curId = id },
    renderStats: msg => messages.push(msg), renderTabBar: noop, updateTitle: noop,
    armSaveCadence: noop, refreshLibrary: noop, draftKeyFor: t => t.path,
    documentAlert: t => alerts.add(t), clearProtection: t => alerts.delete(t),
    askSave: () => deps.choose(), choose: () => 'discard',
    invoke: async (cmd,args) => { calls.push(cmd); return deps.reply(cmd,args) },
    reply: () => ({}), enqueueTabEdit: (_,job) => Promise.resolve().then(job),
    applyEdit: () => { tabs[0].dirty = true; tabs[0].rev++ },
    srcModeOn: false, updateDocInfo: noop,
  }
  const modules = {
    save: ['saveTab','saveAll'], history: ['restoreHistoryVersion','applyDocumentText'],
    lifecycle: ['onCloseRequested','tabTitle','retireDraft','queueDraft'], tabs: ['closeTab'],
  }
  const body = Object.entries(modules).flatMap(([file,names]) =>
    names.map(name => functionSource('documents/'+file,name))).join('\n')
  const api = Function(...Object.keys(deps), `
    let savingAll=false, closePrompt=false, historyTarget
    const draftTails=new Map()
    ${stripTypeScriptTypes(body)}
    return {saveAll,closeTab,onCloseRequested,restoreHistoryVersion}
  `)(...Object.values(deps))
  return { ...api, deps, tabs, calls, messages, alerts, editTail }
}

test('save all waits for pending input and retains failed tab alert', async () => {
  const {tabs:[a,b],deps,editTail,saveAll,alerts,messages} = setup()
  a.dirty = false
  editTail.set('a', Promise.resolve().then(() => { a.dirty=true; editTail.delete('a') }))
  deps.reply = (cmd,args) => {
    if (cmd === 'save_document' && args.tab === 'a') throw Error('full')
    return {}
  }
  await saveAll()
  assert.ok(a.dirty && alerts.has(a) && !b.dirty)
  assert.match(messages.at(-1), /已保存 1 .*未保存.*a.md/)
})

test('renaming a discarded tab during another prompt cancels all cleanup', async () => {
  const {deps,tabs,calls,onCloseRequested} = setup()
  deps.choose = () => { if (deps.docState.curId === 'b') tabs[0].path='other.md'; return 'discard' }
  await onCloseRequested()
  assert.deepEqual(calls, [])
})

test('duplicate close and failed native close keep draft and alert', async () => {
  const {deps,tabs,calls,alerts,closeTab,onCloseRequested} = setup()
  alerts.add(tabs[0])
  deps.reply = () => { throw Error('offline') }
  await Promise.all([closeTab('a'),closeTab('a'),onCloseRequested()])
  assert.deepEqual(calls,['close_document'])
  assert.ok(alerts.has(tabs[0]) && tabs[0].dirty)
})

test('queued input while reading current text blocks history replacement', async () => {
  const {deps,calls,editTail,restoreHistoryVersion} = setup()
  deps.reply = cmd => {
    if (cmd === 'get_document_text') editTail.set('a',Promise.resolve())
    return cmd
  }
  await assert.rejects(restoreHistoryVersion('a.md','v'),/正在编辑/)
  assert.ok(!calls.includes('edit'))
})

test('history replacement remains pending until saved', async () => {
  const {deps,tabs,calls,restoreHistoryVersion} = setup()
  tabs[0].dirty=false
  deps.reply = cmd => cmd
  await restoreHistoryVersion('a.md','v')
  assert.ok(tabs[0].dirty && tabs[0].restoredPending)
  assert.deepEqual(calls,['history_read','get_document_text','edit'])
})
