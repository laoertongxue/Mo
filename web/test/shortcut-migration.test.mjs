import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { functionSource, modules } from './sources.ts'
import { navigationKeys, navigationCommand, setNavigationKeys } from '../src/shortcuts.ts'
import {
  clearClosedTabs, recordTabClose, takeClosedPath, readCommands, readTyporaShortcuts, storeTyporaShortcuts,
} from '../src/command-preferences.ts'
import { canClose } from '../src/save-state.ts'
import { decideRunCmd } from '../src/editor-context.ts'

// 运行实际处理函数，文件、窗口、编辑器和菜单均用内存替身。
const noop = () => {}
const load = (file, name, ctx) =>
  runInNewContext(stripTypeScriptTypes(functionSource(file, name)) + '\n' + name, ctx)
const key = (letter, opts = {}) => ({
  key: letter, code: 'Key' + letter, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false,
  getModifierState: () => false, preventDefault: noop, ...opts,
})

test('两套按键都只把 Shift+T 分给重开，原生与 Web 匹配，整理保留显式入口', t => {
  t.after(() => setNavigationKeys(false))
  const rust = readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.match(rust, /\("tidy", "整理中文排版…", None\)/)
  assert.equal(rust.match(/CmdOrCtrl\+Shift\+T/g)?.length, 1)
  assert.match(rust, /\("reopen-tab", [^\n]+Some\("CmdOrCtrl\+Shift\+T"\)/)
  assert.match(html, /data-cmd="tidy"[^>]*>整理中文排版…<\/button>/)
  assert.match(html, /data-cmd="reopen-tab".*CmdOrCtrl\+Shift\+T/)
  assert.match(modules('app/palette'), /id: 'tidy',\s*group: '写作',\s*label: '整理中文排版…',\s*run: .*tidyDocument/)
  for (const typora of [false, true]) {
    setNavigationKeys(typora)
    for (const [id, accel] of Object.entries(navigationKeys)) {
      if (!accel) continue
      assert.ok(typora
        ? rust.includes('("' + id + '", true) => Some("' + accel + '")')
        : rust.split('\n').some(line => line.includes('("' + id + '",') && line.includes('Some("' + accel + '")')))
    }
    for (const mac of [true, false]) {
      const mod = { metaKey: mac, ctrlKey: !mac }
      assert.equal(navigationCommand(key('T', { ...mod, shiftKey: true })), 'reopen-tab')
      assert.equal(navigationCommand(key('O', { ...mod, shiftKey: true })), typora ? 'quick-open' : 'outline')
      assert.equal(navigationCommand(key('J', mod)), typora ? 'scroll-selection' : 'navigate')
      assert.equal(navigationCommand(key('O', { ...mod, altKey: true, key: 'ø' })), typora ? 'outline' : undefined)
      assert.equal(navigationCommand(key('J', { ...mod, altKey: true, key: '∆' })), typora ? 'navigate' : undefined)
    }
    assert.equal(navigationCommand(key('O')), undefined)
    assert.equal(navigationCommand(key('T', { shiftKey: true, altKey: true })), undefined)
    assert.equal(navigationCommand(key('J', { shiftKey: true })), undefined)
    assert.equal(navigationCommand(key('O', { altKey: true, getModifierState: () => true })), undefined)
  }
})

test('切换方案不丢置顶和附加键位，旧配置不能抢占 Shift+T，原生菜单失败不切网页端', async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const prefs = JSON.stringify({ pinned: ['find'], keys: { find: 'CmdOrCtrl+Shift+J', tidy: 'CmdOrCtrl+Shift+T' } })
  const data = new Map([['mo-command-prefs-v1', prefs]])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => data.get(k), setItem: (k, v) => data.set(k, v),
  } })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old)
    else delete globalThis.localStorage
    setNavigationKeys(false)
  })
  assert.equal(readTyporaShortcuts(), false)
  const ctx = {
    isTauri: () => true, setNavigationKeys, paintShortcutChrome: noop,
    invoke: async () => { throw Error('menu') },
  }
  const apply = load('app/help', 'applyTyporaShortcuts', ctx)
  await assert.rejects(apply(true), /menu/)
  assert.equal(navigationKeys.navigate, 'CmdOrCtrl+J')
  ctx.invoke = async (cmd, args) => {
    assert.equal(cmd, 'refresh_app_menu')
    assert.equal(args.typoraShortcuts, true)
  }
  await apply(true)
  assert.equal(navigationKeys.navigate, 'CmdOrCtrl+Alt+J')
  assert.ok(storeTyporaShortcuts(true) && readTyporaShortcuts())
  assert.equal(data.get('mo-command-prefs-v1'), prefs)
  assert.deepEqual(readCommands([{ id: 'find' }, { id: 'tidy' }]).keys, { find: 'CmdOrCtrl+Shift+J' })
})

test('网页按键和原生菜单都保护输入控件、模态层和组字，长按不重复重开', () => {
  const calls = [], handlers = []
  const ctx = {
    document: { addEventListener: (_, fn) => handlers.push(fn), getElementById: () => null, querySelector: () => null },
    baseCommands: ['tidy', 'reopen-tab', 'quick-open', 'scroll-selection'].map(id => ({ id, run: () => calls.push(id) })),
    proxy: { ime: {} }, editorState: {}, modalStack: [], viewZoom: 1, decideRunCmd, navigationCommand,
    readTyporaShortcuts: () => false, textEntryFocused: () => false, modalLayerOpen: () => false,
  }
  load('app/shortcuts', 'wireShortcuts', ctx)()
  const dispatch = handlers.at(-1)
  const toolbar = modules('app/toolbar')
  const menu = toolbar.slice(toolbar.indexOf('const runCmd ='), toolbar.indexOf("moreMenu.addEventListener('click'"))
  const run = runInNewContext(stripTypeScriptTypes(menu) + '\nrunCmd', ctx)
  const both = () => { dispatch(key('T', { shiftKey: true })); run('reopen-tab') }
  ctx.textEntryFocused = () => true
  both()
  ctx.textEntryFocused = () => false
  ctx.modalStack.push({})
  both()
  ctx.modalStack.pop()
  ctx.proxy.ime.isComposing = true
  both()
  ctx.proxy.ime.isComposing = false
  ctx.editorState.srcComposing = true
  both()
  ctx.editorState.srcComposing = false
  for (const flag of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])
    dispatch(key('T', { shiftKey: true, ...flag }))
  assert.deepEqual(calls, [])
  both()
  run('quick-open')
  run('scroll-selection')
  assert.deepEqual(calls, ['reopen-tab', 'reopen-tab', 'quick-open', 'scroll-selection'])
})

function session() {
  clearClosedTabs()
  const opened = [], messages = []
  const ctx = {
    tabs: [], docState: { curId: 'current' }, closePrompt: false, reopening: false, editTail: new Map(),
    configState: { prefs: { recordRecent: true }, settings: { recent: ['prior-session.md'] } },
    recordTabClose, clearClosedTabs, takeClosedPath, canClose, tabTitle: t => t.path,
    rememberPosition: noop, forgetPosition: noop,
    askSave: async () => 'discard', retireDraft: noop, dropImgBytes: noop, clearProtection: noop,
    gotoTab: async id => { ctx.docState.curId = id }, invoke: async () => true, renderTabBar: noop,
    doOpen: noop, openPath: async (...args) => { opened.push(args) },
    renderStats: msg => messages.push(msg), reportFailure: msg => messages.push(msg),
  }
  const close = load('documents/tabs', 'closeTab', ctx)
  const reopen = load('app/desktop', 'reopenClosedTab', ctx)
  return { ctx, close, reopen, opened, messages }
}

test('已命名标签成功关闭才入栈，丢弃只传路径，取消、保存失败、回收站与匿名标签不入栈', async () => {
  const { ctx, close, reopen, opened } = session()
  ctx.tabs.push({ id: 'current', path: 'a.md', dirty: true, rev: 2, activeRaw: '丢弃内容' },
    { id: 'b', path: 'b.md' }, { id: 'c', path: 'c.md' }, { id: 'd', path: '' })
  ctx.askSave = async () => 'cancel'
  assert.equal(await close('current'), false)
  ctx.askSave = async () => 'save'
  ctx.saveTab = async () => false
  assert.equal(await close('current'), false)
  ctx.invoke = async () => { throw Error('failed') }
  assert.equal(await close('b'), false)
  await reopen()
  assert.deepEqual(opened, [])
  ctx.invoke = async () => true
  ctx.askSave = async () => 'discard'
  assert.ok(await close('current'))
  assert.ok(await close('c', 'trash'))
  assert.ok(await close('d'))
  assert.match(functionSource('documents/history', 'trashCurrentFile'), /closeTab\(t.id, 'trash'\)/)
  await reopen()
  await reopen()
  assert.deepEqual(opened, [['a.md']])
})

test('后关先开、去重、跳过手动重开和失效文件，关闭期间不消耗记录，重入只开一次', async () => {
  const { ctx, reopen, opened, messages } = session()
  for (const name of ['b', 'a', 'b', 'gone', 'open']) recordTabClose(name, 'user', true)
  ctx.tabs.push({ path: 'open', dirty: true })
  ctx.openPath = async path => { opened.push(path); if (path === 'gone') throw Error('missing') }
  ctx.closePrompt = true
  await reopen()
  ctx.closePrompt = false
  ctx.closeTab.busy = true
  await reopen()
  assert.deepEqual(opened, [])
  ctx.closeTab.busy = false
  await Promise.all([reopen(), reopen()])
  assert.deepEqual(opened, ['gone', 'b'])
  assert.match(messages.at(-1), /已跳过/)
  await reopen()
  await reopen()
  assert.deepEqual(opened, ['gone', 'b', 'a'])
  recordTabClose('gone', 'user', true)
  await reopen()
  assert.match(messages.at(-1), /无法打开/)
})

test('连按关闭和重开只恢复刚关闭的文件，取消和回收时不消耗旧路径', async () => {
  const {ctx,close,reopen,opened}=session()
  recordTabClose('earlier.md','user',true)
  ctx.tabs.push({ id:'target', path:'file.md', dirty:true, rev:1 }, { id:'current', path:'other.md' })
  ctx.askSave=async ()=>'cancel'
  await Promise.all([close('target'),reopen()])
  assert.deepEqual(opened,[])
  ctx.tabs[0].dirty=false
  await Promise.all([close('target'),reopen(),reopen()])
  assert.deepEqual(opened,[['file.md']])
  ctx.tabs.push({id:'other',path:'trash.md'})
  await Promise.all([close('other','trash'),reopen()])
  assert.deepEqual(opened,[['file.md']])
  await reopen()
  assert.deepEqual(opened,[['file.md'],['earlier.md']])
})

test('隐私关闭或清空记录后不回放旧路径，回收站也清掉同路径旧条目', async () => {
  const { ctx, reopen, opened } = session()
  recordTabClose('private', 'user', true)
  ctx.configState.prefs.recordRecent = false
  await reopen()
  ctx.configState.prefs.recordRecent = true
  recordTabClose('trash', 'user', true)
  recordTabClose('trash', 'trash', true)
  recordTabClose('hidden', 'user', false)
  await reopen()
  assert.deepEqual(opened, [])
  assert.match(functionSource('settings/controller', 'saveSettings'), /if \(cleared \|\| s.recent_hidden\)\s*{\s*clearClosedTabs\(\)/)
  for (let i = 0; i < 25; i++) recordTabClose(String(i), 'user', true)
  for (let i = 24; i >= 5; i--) assert.equal(takeClosedPath(), String(i))
  assert.equal(takeClosedPath(), undefined)
})

test('快速打开只展示文件，保留最近文件授权索引，搜索包含前 40 条以外的笔记', () => {
  const notes = Array.from({ length: 57 }, (_, i) => ({ path: 'lib/' + i + '.md', title: '样例' + i }))
  const opened = []
  let items, search
  const panel = {
    el: { querySelector: () => null }, open: heading => assert.equal(heading, '快速打开文件'),
    setCommands: (list, extra) => { items = list; search = extra },
  }
  const ctx = {
    paletteEpoch: 0, commandPalette: { get: () => panel }, library: { getNotes: () => notes },
    tabs: [{ id: 'one', path: notes[0].path }, { id: 'two', path: '' }],
    tabTitle: t => t.path, pathLabel: p => p, openShelfDoc: path => opened.push(path),
    openRecentDocument: index => opened.push(index), gotoTab: id => opened.push(id),
    configState: { prefs: { recordRecent: true }, settings: { recent: [notes[0].path, 'else.md'] } },
  }
  const show = load('app/palette', 'openCommandPalette', ctx)
  show(true)
  assert.ok(items.every(item => /^(tab-|note-|recent-|open$)/.test(item.id)))
  assert.equal(items.filter(item => item.hint === notes[0].path).length, 1)
  assert.ok(!items.some(item => item.id === 'tab-two'))
  items.find(item => item.id === 'tab-one').run()
  items.find(item => item.hint === 'else.md').run()
  search('样例56')[0].run()
  assert.deepEqual(opened, ['one', 1, 'lib/56.md'])
  ctx.configState.prefs.recordRecent = false
  show(true)
  assert.ok(!items.some(item => item.id.startsWith('recent-')))
})

test('滚动到选区跟随活动端，保留源码反选，跨块定位等待挂载时切标签则中止', async () => {
  const tab = { id: 'a', rev: 3 }
  const offsets = []
  let mounted = false
  const editorState = {
    viewMode: 'split', splitLastSource: true, activeBlock: 2, caretRaw: 1,
    v: { nodeAt: () => mounted ? {} : null, async scrollToBlock(i) { assert.equal(i, 8); mounted = true } },
  }
  const srcMode = {
    selectionStart: 5, selectionEnd: 23, selectionDirection: 'backward',
    setSelectionRange(start, end, direction) {
      this.selectionStart = start
      this.selectionEnd = end
      this.selectionDirection = direction
    },
  }
  const ctx = {
    cur: () => tab, editorState, srcMode,
    revealSourceOffset: at => { offsets.push(at); srcMode.setSelectionRange(at, at, 'none') },
    proxy: { ta: { selectionStart: 1, selectionEnd: 3, selectionDirection: 'forward' } },
    selection: { spanSel: { aBlock: 2, aRaw: 0, fBlock: 8, fRaw: 4 } },
    scroller: { scrollTop: 0, clientHeight: 500, getBoundingClientRect: () => ({ top: 10 }) },
    sourceOf: async () => 'abcdef', normToRaw: (_, n) => n,
    caretRect: (_node, _raw, offset) => { offsets.push(offset); return { top: 700 } },
  }
  const scroll = load('app/palette', 'scrollToSelection', ctx)
  await scroll()
  assert.deepEqual([srcMode.selectionStart, srcMode.selectionEnd, srcMode.selectionDirection], [5, 23, 'backward'])
  editorState.splitLastSource = false
  await scroll()
  assert.equal(ctx.scroller.scrollTop, 490)
  ctx.selection.spanSel = null
  await scroll()
  ctx.proxy.ta.selectionEnd = 1
  await scroll()
  mounted = false
  editorState.v.scrollToBlock = async () => { mounted = true; ctx.cur = () => ({ id: 'b' }) }
  await scroll()
  assert.deepEqual(offsets, [5, 4, 3, 1])
})
