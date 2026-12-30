import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('主窗口标题栏的原生拖动区域具备对应的 Tauri 拖动权限', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const cap = JSON.parse(readFileSync(new URL('../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'))
  assert.match(html, /id="topbar"[^>]*\bdata-tauri-drag-region\b/)
  assert.deepEqual(cap.windows, ['main'])
  assert.ok(cap.permissions.includes('core:window:allow-start-dragging'))
})
