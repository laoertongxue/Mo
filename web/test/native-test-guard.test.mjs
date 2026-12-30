import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { requireWindowOptIn, singleLaunch } from '../../scripts/native-test-guard.mjs'

test('默认、诊断、压力及输入法选项都不能授权开窗', () => {
  for (const args of [[], ['--endurance'], ['--manual-ime','--repeat-ime'], ['--allow-one-window=false']])
    assert.throws(() => requireWindowOptIn(args), /未启动图形应用/)
  assert.doesNotThrow(() => requireWindowOptIn(['--allow-one-window']))
})

test('模拟启动器同时或重复请求只放行第一次，首次失败也不循环重试', () => {
  for (const fail of [false,true]) {
    let attempts = 0
    const run = singleLaunch(() => {
      attempts++
      if (fail) throw Error('模拟启动失败')
      return {}
    })
    if (fail) assert.throws(run, /模拟启动失败/)
    else run()
    for (let i = 0; i < 500; i++) assert.throws(run, /阻止再次启动/)
    assert.equal(attempts, 1)
  }
})

for (const name of ['benchmark-writing','test-markdown','test-writing']) {
  test('原生脚本在副作用之前检查授权，且没有直接启动或置顶路径 · ' + name, () => {
    const body = readFileSync(new URL('../../scripts/' + name + '.mjs',import.meta.url),'utf8')
    const gate = body.indexOf('requireWindowOptIn()')
    assert.ok(gate >= 0 && gate < body.search(/execFileSync\(|mkdtempSync\(|createServer\(/))
    assert.match(body, /singleLaunch\(spawn\)/)
    assert.doesNotMatch(body, /\bspawn\(|alwaysOnTop:\s*true|visibleOnAllWorkspaces:\s*true/)
    assert.equal((body.match(/\blaunch\(/g) ?? []).length, 1)
  })
}
