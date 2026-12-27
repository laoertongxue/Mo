import assert from 'node:assert/strict'
import test from 'node:test'
import { foldEqIn, inlineOccurrences, scanEqSpans } from '../src/eq-fold.ts'
import { enhanceWikilinks, finalizeExportStage } from '../src/render-post.ts'

test('公式、变长反引号、链接目标和转义不抢占正文 UTF-16 区间', () => {
  const prefix = '😀 $==x==$ $$==y==$$ ``a`==x==`` [a](url/==x==) \\==x== &#61;&#61;x== '
  const full = '==a &amp; b=='
  assert.deepEqual(scanEqSpans(prefix + full), [{ start: prefix.length, end: prefix.length + full.length, inner: 'a & b' }])
  assert.deepEqual(scanEqSpans('<code>==x==</code> [[a|==z==]] ==y==').map(s => s.inner), ['y'])
  assert.deepEqual(scanEqSpans('==x\\== ==y==').map(s => s.inner), ['y'])
})

test('双链按次区分转义、实体、偶数反斜杠及表格别名', () => {
  const src = '`[[x]]` $[[x]]$ \\[[x]] &#91;&#91;x]] \\\\[[x]] [[文\\|别名]]'
  assert.deepEqual(inlineOccurrences(src, 'wiki').map(s => [s.inner, s.literal]),
    [['x', true], ['x', true], ['x', false], ['文|别名', false]])
})

// 仅模拟后处理所用的离屏节点操作，不读写文稿或启动浏览器。
function element(tag: string, ...children: any[]) {
  const el: any = {
    tagName: tag.toUpperCase(), dataset: {}, style: {}, childNodes: [],
    get children() { return this.childNodes.filter((c: any) => c.tagName) },
    get firstElementChild() { return this.children[0] },
    get textContent() { return this.childNodes.map((c: any) => c.textContent).join('') },
    set textContent(value) { this.replaceChildren(value) },
    getAttribute(key: string) { return key === 'data-src' ? this.dataset.src : null },
    setAttribute(key: string, value: string) { if (key === 'data-src') this.dataset.src = value },
    matches(selector: string) {
      return selector.split(', ').some(s => {
        if (s.endsWith('[data-src]') && !this.dataset.src) return false
        const name = s.replace(/:only-child|\[data-src\]/g, '')
        return name === tag || name === '.' + this.className || (name === '[data-math-style]' && this.math)
      })
    },
    closest(s: string) { return this.matches(s) ? this : this.parentElement?.closest(s) },
    all() { return this.childNodes.flatMap((c: any) => [c, ...(c.all?.() ?? [])]) },
    querySelectorAll(s: string) { return this.all().filter((c: any) => c.matches?.(s)) },
    querySelector(s: string) { return this.querySelectorAll(s)[0] },
    appendChild(c: any) {
      if (typeof c === 'string') c = text(c)
      c.parentElement = c.parentNode = this
      this.childNodes.push(c)
    },
    append(c: any) { this.appendChild(c) },
    replaceChildren(...cs: any[]) { this.childNodes = []; cs.forEach(c => this.appendChild(c)) },
    replaceChild(f: any, c: any) { c.replaceWith(...f.childNodes) },
  }
  el.replaceChildren(...children)
  return el
}
function text(data: string): any {
  return { data, nodeValue: data, textContent: data, replaceWith(...cs: any[]) {
    const p = this.parentElement
    const list = [...p.childNodes]
    list.splice(list.indexOf(this), 1, ...cs.flatMap(c => c.tagName === 'FRAG' ? c.childNodes : [c]))
    p.replaceChildren(...list)
  } }
}
Object.assign(globalThis, {
  NodeFilter: { SHOW_TEXT: 4 },
  document: {
    createElement: element, createTextNode: text, createDocumentFragment: () => element('frag'),
    createTreeWalker(root: any) {
      const nodes = root.all().filter((c: any) => !c.tagName)
      return { nextNode: () => nodes.shift() }
    },
  },
})
function block(...children: any[]) {
  return Object.assign(element('div', element('p', ...children)), { className: 'blk' })
}

test('混排预览与离屏导出相同，重复处理不折叠同名转义示例', () => {
  const src = '`[[toc]]` $==z==$ \\==x== ==x== [[a|甲]] \\[[a|甲]]'
  for (const preview of [true, false]) {
    const el = block(element('code', '[[toc]]'), Object.assign(element('span', '==z=='), { math: true }), ' ==x== ==x== [[a|甲]] [[a|甲]]')
    const stage = element('div', el)
    for (let i = 0; i < 2; i++) {
      if (preview) {
        enhanceWikilinks(el, src)
        foldEqIn(el, src)
      } else finalizeExportStage(stage, { sources: [src], toc: [] })
      assert.equal(el.textContent, '[[toc]]==z== ==x== x 甲 [[a|甲]]')
      const at = src.lastIndexOf('==x==')
      assert.equal(el.querySelector('mark').dataset.src, `${at}:${at + 5}`)
      assert.equal(el.querySelector('a').dataset.wiki, 'a')
    }
  }
})

test('无源码目录仅替换独立段落，保留代码与目录标题字面量', () => {
  const toc = block('[[toc]]')
  const code = block(element('code', '[[toc]]'))
  const body = block('==正文==')
  finalizeExportStage(element('div', toc, code, body), { toc: [{ level: 1, text: '[[标题]] ==示例==' }] })
  assert.equal(toc.textContent, '目录[[标题]] ==示例==')
  assert.equal(code.textContent, '[[toc]]')
  assert.equal(body.querySelector('mark').textContent, '正文')
})
