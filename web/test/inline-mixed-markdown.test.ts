import assert from 'node:assert/strict'
import test from 'node:test'
import { applyInline } from '../src/inline-format.ts'
import { combineChanges, type TextChange } from '../src/writing.ts'

function edit(src: string, r: TextChange) {
  return src.slice(0, r.start) + r.text + src.slice(r.end)
}

for (const body of ['[文档](https://a/b(c))', '`a[b]`', '**甲** 和 **乙**', '[链接](x) 和 `code`']) {
  test('中文紧邻加粗保留结构 ' + body, () => {
    const src = '前' + body + '后'
    const r = applyInline(src, src.length - 1, 1, 'bold')
    const next = edit(src, r)
    assert.equal(next, '前<strong>' + body + '</strong>后')
    assert.equal(edit(next, applyInline(next, r.selStart, r.selEnd, 'bold')), src)
  })
}

for (const body of ['a`b', '`a', 'a``', '`', '`甲` 和 `乙`', '``a`']) {
  test('代码围栏往返 ' + body, () => {
    const src = '🙂' + body + '后'
    const r = applyInline(src, 2, src.length - 1, 'inline-code')
    const next = edit(src, r)
    assert.equal(next.slice(r.selStart, r.selEnd), body)
    assert.ok(r.text.length > body.length)
    for (const [a, b] of [[r.selStart, r.selEnd], [2, next.length - 1]]) {
      assert.equal(edit(next, applyInline(next, a, b, 'inline-code')), src)
    }
  })
}

test('尖括号内 URL 创建及再次编辑选区一致', () => {
  const url = 'https://a/b(c(d)) 中文'
  const r = applyInline(url, 0, url.length, 'link')
  assert.equal(r.text.slice(r.selStart, r.selEnd), url)
  const again = applyInline(r.text, r.selStart, r.selEnd, 'link')
  assert.ok(again.selectionOnly)
  assert.equal(r.text.slice(again.selStart, again.selEnd), url)
})

test('前方普通括号不属于链接', () => {
  const src = '[说明] 与 [链接](dest)'
  assert.equal(applyInline(src, 1, 3, 'link').text, '[说明]()')
})

test('多段混排合成单次替换，逆向替换和重做保留 UTF-16 与 CRLF', () => {
  const src = '🙂前[文](x)后\r\n\r\n甲a`b乙'
  const change = combineChanges(src, [
    applyInline(src, 3, 9, 'bold'),
    applyInline(src, src.length - 4, src.length - 1, 'inline-code'),
  ])
  assert.ok(change)
  const next = edit(src, change)
  assert.equal(next, '🙂前<strong>[文](x)</strong>后\r\n\r\n甲``a`b``乙')
  const restored = edit(next, {
    start: change.start, end: change.start + change.text.length, text: src.slice(change.start, change.end),
  })
  assert.equal(restored, src)
  assert.equal(edit(restored, change), next)
})

test('链接保留代码里的方括号，再次编辑选中实际目标', () => {
  const label = '说明 `arr[i]`'
  const r = applyInline(label, 0, label.length, 'link')
  assert.equal(r.text, '[说明 `arr[i]`]()')
  const src = '[说明 `arr[i]`](url)'
  const again = applyInline(src, 1, 3, 'link')
  assert.ok(again.selectionOnly)
  assert.equal(src.slice(again.selStart, again.selEnd), 'url')
})

test('代码内星号不参与外层加粗配对', () => {
  const src = '**示例 `**`**'
  assert.equal(applyInline(src, 0, src.length, 'bold').text, '示例 `**`')
})

test('跨两个粗体的可见选区保留各自标记', () => {
  const src = '**甲** 和 **乙**'
  const r = applyInline(src, 2, src.length - 2, 'bold')
  assert.equal(edit(src, r), '<strong>' + src + '</strong>')
  assert.equal(edit(edit(src, r), applyInline(edit(src, r), r.selStart, r.selEnd, 'bold')), src)
})

for (const cmd of ['bold', 'italic', 'strike'] as const) {
  for (const body of ['[链接](x)', '![图](a.png)', '[参考][id]', '[[双链]]', '`a[b]`', '$x+y$']) {
    test(cmd + ' 不拆开 ' + body, () => {
      const raw = '前' + body + '后'
      const r = applyInline(raw, 1, raw.length - 1, cmd)
      const changed = edit(raw, r)
      assert.notEqual(changed, raw)
      assert.equal(changed.slice(r.selStart, r.selEnd), body)
      assert.equal(edit(changed, applyInline(changed, r.selStart, r.selEnd, cmd)), raw)
    })
  }
}
