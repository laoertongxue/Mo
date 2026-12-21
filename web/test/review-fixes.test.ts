import assert from 'node:assert/strict'
import { indentSelection } from '../src/editor/indent.ts'
import { resolveStartupSource } from '../src/shell-flow.ts'

const value = '甲\n乙\n丙\n丁'
const changed = { value: '  甲\n  乙\n  丙\n丁', start: 0, end: 12 }
assert.deepEqual(indentSelection(value, 0, 6, false), changed)
assert.deepEqual(indentSelection(value, 6, 0, false), changed)
assert.deepEqual(indentSelection(changed.value, 0, 12, true), { value, start: 0, end: 6 })
assert.equal(indentSelection(value, 0, 6, true), null)
assert.equal(indentSelection('甲\n\n乙', 0, 4, false)?.value, '  甲\n\n  乙')
assert.deepEqual(resolveStartupSource([], 'old', 'last', ['old'], false), { kind: 'none' })
assert.deepEqual(resolveStartupSource(['new'], 'old', 'last', ['old'], false), { kind: 'path', path: 'new' })

const fence = ['```js', '> 引用', '```'].join('\n')
const shifted = indentSelection(fence, 0, fence.length, false)!
assert.equal(shifted.value, '  ```js\n  > 引用\n  ```')
assert.equal(indentSelection(shifted.value, 0, shifted.end, true)?.value, fence)

for (const group of ['app', 'documents', 'editor', 'library']) {
  const actions = await import('../src/' + group + '/actions.ts')
  const bind = Object.keys(actions).find(k => k.startsWith('connect'))!
  const names = Object.keys(actions).filter(k => k !== bind)
  assert.ok(names.length > 0 && names.every(k => actions[k] === undefined))
  const callbacks = Object.fromEntries(names.map(k => [k, () => k]))
  actions[bind](callbacks)
  assert.throws(() => actions[bind]({}), /重复装配/)
  for (const key of names) assert.equal(actions[key](), key)
}

import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'
const bindings = { connected: false }
runInNewContext(functionSource('app/connect', 'requireActions'), bindings)
assert.throws(() => runInNewContext('requireActions()', bindings), /必须先装配/)
bindings.connected = true
runInNewContext('requireActions()', bindings)
