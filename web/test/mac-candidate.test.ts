import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { bindCandidateTiming } from '../src/editor/mac-candidate.ts'

function fixture(alreadyFocused = false) {
  const listeners = new Map<string, (e: Partial<KeyboardEvent>) => void>()
  const page = new EventTarget()
  const doc: { activeElement: unknown; defaultView: EventTarget } = { activeElement: null, defaultView: page }
  const field = {
    ownerDocument: doc, addEventListener: listeners.set.bind(listeners),
  } as unknown as HTMLTextAreaElement
  if (alreadyFocused) doc.activeElement = field
  let composing = false
  const signals: string[] = []
  bindCandidateTiming(field, () => composing, { postMessage: s => signals.push(s) })
  return {
    signals, page, doc, field,
    mark: (state: boolean) => { composing = state },
    fire: (event: string, data: Partial<KeyboardEvent> = {}) =>
      listeners.get(event)!({ isTrusted: true, ...data }),
  }
}

test('组字进度只发送状态，取编辑器实际组字态，保留首键和重入焦点', () => {
  const { signals, fire, mark } = fixture(true)
  fire('keydown', { code: 'KeyA', key: 'a', isComposing: true })
  mark(true)
  fire('keydown', { code: 'KeyN', key: 'Process', isComposing: false })
  fire('keydown', { code: 'Space', key: ' ' })
  fire('blur')
  fire('focus')
  assert.deepEqual(signals, ['focus', 'plain', 'marked', 'blur', 'focus'])
})

test('合成按键、快捷键、选词键及重复事件均不能冒充拼音字母回执', () => {
  const { signals, fire, mark } = fixture()
  mark(true)
  fire('focus')
  for (const code of ['Space', 'Digit1', 'Enter', 'Backspace', 'Escape']) fire('keydown', { code })
  for (const props of [
    { isTrusted: false }, { repeat: true }, { metaKey: true }, { ctrlKey: true },
    { shiftKey: true }, { altKey: true },
  ]) fire('keydown', { code: 'KeyA', ...props })
  fire('blur')
  assert.deepEqual(signals, ['focus', 'blur'])
})

test('离开页面释放正文的撤销注册，返回缓存页只在原控件仍有焦点时恢复', () => {
  const { page, signals, doc, field } = fixture(true)
  page.dispatchEvent(new Event('pagehide'))
  const restored = () => Object.assign(new Event('pageshow'), { persisted: true })
  doc.activeElement = {}
  page.dispatchEvent(restored())
  assert.deepEqual(signals, ['focus','blur'])
  doc.activeElement = field
  page.dispatchEvent(restored())
  assert.deepEqual(signals, ['focus','blur','focus'])
})

test('macOS 候选队列按序放行，超时不阻塞，换焦点不重放', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mo-candidate-'))
  try {
    const binary = join(dir, 'test')
    const source = fileURLToPath(new URL('../../src-tauri/tests/sogou.m', import.meta.url))
    execFileSync('clang', ['-fobjc-arc', '-fblocks', '-framework', 'WebKit', '-framework', 'Cocoa', source, '-o', binary])
    execFileSync(binary, { timeout: 10_000 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
