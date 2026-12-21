import assert from 'node:assert/strict'
import { clickRange, selectionBreak, stepCaret, safeSuffixLength } from '../src/editing.ts'

for (const unit of ['汉', '👩🏽‍💻', '🇨🇳', 'e\u0301', '\r\n', '😀']) {
  const text = '前' + unit + '后'
  assert.equal(stepCaret(text, 1, 1), 1 + unit.length)
  assert.equal(stepCaret(text, 1 + unit.length, -1), 1)
}
assert.equal(stepCaret('', 0, -1), 0)
assert.equal(stepCaret('末', 1, 1), 1)
assert.equal(safeSuffixLength('😀', 1), 0)
assert.equal(safeSuffixLength('😀', 2), 2)
assert.deepEqual(clickRange('# Hello 世界', 4, 2, 2, 10), { start: 2, end: 7 })
assert.deepEqual(clickRange('# Hello 世界', 4, 3, 2, 10), { start: 2, end: 10 })
assert.equal(clickRange('', 0, 2, 0, 0), null)
assert.equal(selectionBreak(false, false, false), '\n\n')
assert.equal(selectionBreak(true, false, false), '\\\n')
assert.equal(selectionBreak(false, true, false), '<br>')
assert.equal(selectionBreak(false, false, true), '\n')
console.log('editing ok')
