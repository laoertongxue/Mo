import assert from 'node:assert/strict'
import test from 'node:test'
import { paperPreference, resolvePaper } from '../src/settings/paper.ts'
test('纸张偏好只接收已知值，跟随系统可动态切换', () => {
  for (const saved of [null, '', 'unknown', 'system']) {
    assert.equal(resolvePaper(paperPreference(saved), false), 'light')
    assert.equal(resolvePaper(paperPreference(saved), true), 'dark')
  }
  for (const mode of ['light', 'warm', 'dark'] as const) {
    assert.equal(resolvePaper(paperPreference(mode), false), mode)
    assert.equal(resolvePaper(paperPreference(mode), true), mode)
  }
})
