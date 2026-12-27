import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { availableChords, readCommands } from '../src/command-preferences.ts'
import { decideRunCmd } from '../src/editor-context.ts'

// 在独立上下文执行实际事件处理函数，避免加载 Tauri 和启动编辑器。
function handler(file, start, end, result, context) {
  const source = readFileSync(new URL('../src/settings/' + file, import.meta.url), 'utf8')
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from)
  return runInNewContext(stripTypeScriptTypes(source.slice(from, to)) + '\n' + result, context)
}

test('附加键位避开正文重做、关闭标签及已有命令，旧冲突配置不生效', t => {
  const items = [{ id: 'one' }, { id: 'two' }]
  const keys = { one: 'CmdOrCtrl+Shift+Y', two: 'CmdOrCtrl+Shift+D' }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else delete globalThis.localStorage
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => JSON.stringify({ keys }),
  } })
  const choices = availableChords(items)
  assert.ok(!choices.includes(keys.one))
  for (const letter of 'WOSMYZ') assert.ok(!choices.includes('CmdOrCtrl+Alt+Shift+' + letter))
  assert.deepEqual(readCommands(items).keys, { two: keys.two })
})

test('原生菜单格式命令尊重输入焦点，撤销仍交给控件', () => {
  let typing = true
  const calls = []
  const run = handler('../app/toolbar.ts', 'const runCmd =', "moreMenu.addEventListener('click'", 'runCmd', {
    decideRunCmd, textEntryFocused: () => typing, modalLayerOpen: () => false,
    proxy: { ime: {} }, editorState: {}, document: { querySelector: () => null, execCommand: cmd => calls.push(cmd) },
    runInline: cmd => calls.push(cmd), runBlockCommand: cmd => calls.push(cmd),
  })
  run('bold')
  run('h1')
  run('undo')
  assert.deepEqual(calls, ['undo'])
  typing = false
  run('bold')
  assert.deepEqual(calls, ['undo', 'bold'])
})

test('保存等待期间防重复提交，写入失败保留未保存提示并允许重试', async () => {
  let attempts = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  const state = {
    el: { hidden: false, inert: false }, saveBtn: { focus() {} }, openedSnap: {}, settingsDirty: true,
    updateDirty() {}, collect: () => ({}), general: {}, h: { onSave() { attempts++; return pending } },
  }
  const finish = handler('./page.ts', 'async function finish(', 'function abandon(', 'finish', state)
  const first = finish()
  finish()
  assert.equal(attempts, 1)
  release()
  await first
  assert.equal(state.settingsDirty, true)
  assert.equal(state.el.inert, false)
  await finish()
  assert.equal(attempts, 2)
})

test('附加快捷键跳过输入控件、组字和长按，仅执行一次并记录命令', () => {
  const calls = []
  let typing = true
  let keydown
  const context = {
    document: { addEventListener: (_, listener) => { keydown = listener } },
    isMac: () => false, proxy: { ime: {} }, editorState: {}, modalStack: [],
    modalLayerOpen: () => false, textEntryFocused: () => typing, readOnly: false,
    baseCommands: [{ id: 'one', run: () => calls.push('run') }],
    readCommands: () => ({ keys: { one: 'CmdOrCtrl+Shift+D' } }),
    recordCommand: (_, id) => calls.push(id),
  }
  handler('../app/shortcuts.ts', "document.addEventListener('keydown'", '// F5', '', context)
  const event = {
    code: 'KeyD', ctrlKey: true, metaKey: false, shiftKey: true, getModifierState: () => false,
    preventDefault: () => calls.push('prevent'), stopImmediatePropagation() {},
  }
  keydown(event)
  typing = false
  keydown({ ...event, isComposing: true })
  keydown({ ...event, keyCode: 229 })
  keydown({ ...event, getModifierState: () => true })
  assert.deepEqual(calls, [])
  keydown(event)
  keydown({ ...event, repeat: true })
  assert.deepEqual(calls, ['prevent', 'one', 'run', 'prevent'])
})
