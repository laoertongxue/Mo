import assert from 'node:assert/strict'
import test from 'node:test'

// 仅模拟单一文本节点及光标探针，不读取应用页面。
class Leaf {
  nodeType = 3
  compareDocumentPosition(other) {
    const nodes = this.parentElement.childNodes
    return nodes.indexOf(other) > nodes.indexOf(this) ? 4 : 2
  }
  constructor(data) { this.data = data }
}
globalThis.Text = Leaf
globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 }
globalThis.NodeFilter = { SHOW_TEXT: 4 }
globalThis.document = {
  createElement: () => ({ style: {}, setAttribute() {} }),
  createTreeWalker(root) {
    const nodes = [...root.childNodes]
    return { nextNode() { return this.currentNode = nodes.shift() } }
  },
}
const { sourceToDom, domToSource } = await import('../src/caret.ts')
function paragraph(src, parts = [src]) {
  const root = {
    nodeType: 1, tagName: 'P', childNodes: parts.map(text => new Leaf(text)),
    getAttribute: () => '0:' + src.length, closest: () => null,
    contains: () => true, querySelectorAll: () => [],
  }
  root.firstChild = root.childNodes[0]
  for (const node of root.childNodes) node.parentElement = root
  return root
}

for (const unit of ['𠀀', '👩🏽‍💻', '🇨🇳', '好\u{E0100}', 'a\u0301']) {
  test('中文段落双向定位不拆分 ' + unit, () => {
    const src = '甲' + unit + '乙'
    const root = paragraph(src)
    const edges = [0, 1, src.length - 1, src.length]
    for (let i = 0; i <= src.length; i++) {
      const dom = sourceToDom(root, src, i).off
      const raw = domToSource(root, src, root.firstChild, i)
      if (edges.includes(i)) {
        assert.equal(dom, i)
        assert.equal(raw, i)
      } else {
        assert.ok(edges.slice(1, 3).includes(dom), '源码定位拆字 ' + i)
        assert.equal(raw, dom)
      }
    }
  })
}

test('块标签间排版换行不计入元素子节点边界', () => {
  const root = paragraph('甲乙', ['\n', '甲', '乙'])
  assert.equal(domToSource(root, '甲乙', root, 2), 1)
})
