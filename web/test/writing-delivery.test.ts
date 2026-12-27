import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { functionSource } from './sources.ts'

// 只提供导出副本用到的 DOM 接口，不读写系统剪贴板。
function link(label: string, href: string, width = label.length) {
  const attrs = { 'data-src': '3:' + (3 + width), href }
  return {
    attrs, style: {}, textContent: label, suffix: '', note: '', childElementCount: 0,
    getAttribute: (name: string) => attrs[name],
    setAttribute(name: string, value: string) { attrs[name] = value },
    after(value: string) { this.suffix += value },
    get childNodes() { return [this.textContent] },
    replaceWith(_text: string, sup: any) { this.note = sup.textContent },
  }
}
function fixture(...links: ReturnType<typeof link>[]) {
  const notes: string[] = []
  const article = {
    style: {}, removeAttribute() {},
    querySelectorAll: (q: string) => q === 'a' || q === 'a[data-src][href]' ? links : [],
    append(el: any) { notes.push(el.textContent) },
    get outerHTML() {
      return links.map(a => a.textContent + a.note + a.suffix).join(' ') + notes.join('\n')
    },
  }
  const doc = {
    createElement: () => ({ setAttribute() {}, append() {}, showModal() {} }),
    querySelector: (q: string) => q === '.md-export-stage' ? article : null,
    documentElement: article,
    body: { append() {} },
  }
  const ctx: any = {
    document: doc,
    DOMParser: class { parseFromString() { return doc } },
    HTMLIFrameElement: class { srcdoc = '<a>' + links[0]?.textContent + '</a>' },
  }
  const names = ['separateLinkPunctuation', 'showWritingPreview', 'publicationHtml', 'publicationText']
  runInNewContext(stripTypeScriptTypes(names.map(name => functionSource('writing-ui', name)).join('\n')), ctx)
  return ctx
}

test('手机预览只将裸网址的句末标点移出锚点，正文不丢字', () => {
  const base = 'https://example.test/中文?q=1&n=2'
  const label = base + '。'
  const a = link(label, encodeURI(label))
  const c = fixture(a)
  const frame = new c.HTMLIFrameElement()
  c.showWritingPreview('手机预览', frame)
  assert.equal(a.textContent, base)
  assert.equal(a.attrs.href, encodeURI(base))
  assert.equal(a.suffix, '。')
  assert.equal(frame.srcdoc, '<!doctype html>' + label)
})

test('公众号先分离中文标点再去重和编号，知乎保留可点击地址', () => {
  const base = 'https://example.test/a%20b'
  const a = link(base + '。', base + '%E3%80%82')
  const b = link(base + '！？', base + '！？')
  assert.equal(fixture(a, b).publicationHtml('', true),
    base + '[1]。 ' + base + '[1]！？参考链接\n[1] ' + base)
  const www = link('www.example.test/a，', 'http://www.example.test/a%EF%BC%8C')
  assert.equal(fixture(www).publicationHtml('', false), 'www.example.test/a，')
  assert.equal(www.attrs.href, 'http://www.example.test/a')
  assert.equal(www.suffix, '，')
})

test('显式链接、不同文案、网址内部或原样编码的标点不改写', () => {
  const url = 'https://example.test/甲。'
  for (const a of [
    link(url, encodeURI(url), url.length + 2),
    link(url, encodeURI(url), url.length * 2 + 4),
    link('文案。', encodeURI(url)),
    link(url, 'https://other.test/a%E3%80%82'),
    link(url + '乙', encodeURI(url + '乙')),
    link(encodeURI(url), encodeURI(url)),
  ]) {
    const { textContent, attrs: { href } } = a
    fixture(a).publicationHtml('', false)
    assert.equal(a.textContent, textContent)
    assert.equal(a.attrs.href, href)
    assert.equal(a.suffix, '')
  }
})

test('纯文本保留中文标点，渲染已有换行时不重复插入，紧邻段落仍有分隔', () => {
  const pieces = ['甲。', '\n乙！', '丙？']
  const plain = {
    querySelectorAll: () => pieces.map((_, i) => ({
      nextSibling: { nodeType: 3, textContent: pieces[i + 1] },
      after: (text: string) => { pieces[i] += text },
    })),
    get textContent() { return pieces.join('') },
  }
  assert.equal(fixture().publicationText(plain), '甲。\n乙！\n丙？\n')
})
