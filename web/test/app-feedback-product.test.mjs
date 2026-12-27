import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'

function checker(fetch, timeout = false) {
  const failures = []
  const stats = []
  const code = stripTypeScriptTypes(functionSource('app/updates', 'checkUpdates'))
  const check = runInNewContext('(' + code + ')', {
    fetch, AbortController, setTimeout: fn => timeout ? setTimeout(fn, 0) : setTimeout(fn, 12000),
    clearTimeout, invoke: async () => '0.4.3',
    reportFailure: (msg, action) => failures.push({ msg, action }),
    renderStats: msg => stats.push(msg),
  })
  return { check, failures, stats }
}

test('无效发布版本不能报最新，手动检查可重试', async () => {
  const { check, failures, stats } = checker(async () => ({ ok: true, json: async () => ({}) }))
  await check(true)
  assert.equal(stats.length, 0)
  assert.match(failures[0].msg, /无法识别发布版本/)
  assert.equal(failures[0].action.label, '重试')
})

test('离线自动检查不打断写作', async () => {
  const { check, failures, stats } = checker(async () => { throw Error('offline') })
  await check(false)
  assert.equal(failures.length + stats.length, 0)
})

test('手动检查超时取消请求并提示重试', async () => {
  const { check, failures } = checker((_, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort')))), true)
  await check(true)
  assert.match(failures[0].msg, /超时/)
  assert.equal(typeof failures[0].action.run, 'function')
})
