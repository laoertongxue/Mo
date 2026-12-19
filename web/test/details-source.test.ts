// 2026-12-18 第四轮：<details> 展开/闭合并写回源码（纯字符串扫描 + open 属性增删 + 光标位移）。
import assert from 'node:assert/strict'
import { detailsCaretAfter, scanDetailsTags, setDetailsOpenInSource } from '../src/details-source.ts'

const open = (src: string, ord = 0) => setDetailsOpenInSource(src, ord, true)!
const close = (src: string, ord = 0) => setDetailsOpenInSource(src, ord, false)!

// 1) 基本：<details> ↔ <details open>，其余内容/闭标签原样
{
  const src = '<details>\n<summary>标题</summary>\n\n内容一段\n\n</details>'
  assert.equal(open(src), '<details open>\n<summary>标题</summary>\n\n内容一段\n\n</details>')
  assert.equal(close(open(src)), src, '加 open 再删应字节还原')
  assert.equal(open(open(src)), open(src), '已是 open → 幂等返回原串（不发空 edit）')
  assert.equal(close(src), src, '本来没 open → 幂等')
  assert.equal(setDetailsOpenInSource(src, 1, true), null, '不存在的序号返回 null')
  assert.equal(setDetailsOpenInSource('', 0, true), null)
}

// 2) 其它属性 / 空白 / 大小写保留
{
  assert.equal(open('<details class="x" data-open="1">\n</details>'), '<details open class="x" data-open="1">\n</details>')
  assert.equal(open('<details data-x="open">\n</details>'), '<details open data-x="open">\n</details>', 'data-x="open" 不算 open 属性')
  assert.equal(open('<DETAILS class=x>\n</DETAILS>'), '<DETAILS open class=x>\n</DETAILS>')
  assert.equal(open('<details/>'), '<details open/>')
  // open 属性各种写法（大小写/带值/多行）都能删，且删掉相邻空白
  const variants = [
    ['<details open class="x">\n</details>', '<details class="x">\n</details>'],
    ['<details class="x" open>\n</details>', '<details class="x">\n</details>'],
    ['<details open="open" data-x="open">\n</details>', '<details data-x="open">\n</details>'],
    ['<details OPEN>\n</details>', '<details>\n</details>'],
    ['<details  open  >\n</details>', '<details>\n</details>'],
    ['<details open/>', '<details/>'],
    ['<details\n  open\n  class="x">\n</details>', '<details\n  class="x">\n</details>'],
    ['<details\n  class="x"\n  open\n>\n</details>', '<details\n  class="x">\n</details>'],
  ] as const
  for (const [src, want] of variants) {
    assert.equal(close(src), want, `close ${JSON.stringify(src.split('\n')[0])}`)
    assert.equal(scanDetailsTags(src)[0]?.hasOpenAttr, true)
  }
  // 已 open 的标签再 open 必须原样（保留 open="..." 值等）
  for (const [src] of variants) assert.equal(open(src), src)
}

// 3) 多个 / 嵌套 details：按真实开标签的文档序（先外后内）匹配
{
  const nested = '<details>\n<summary>外</summary>\n\n<details class="in">\n<summary>内</summary>\n\n内文\n\n</details>\n\n外文\n\n</details>'
  const tags = scanDetailsTags(nested)
  assert.equal(tags.length, 2)
  assert.ok(tags[0]!.start < tags[1]!.start, '外在前、内在后')
  const a = open(nested, 0)
  assert.ok(a.startsWith('<details open>\n<summary>外</summary>') && a.includes('\n<details class="in">'), '只开外层')
  const b = open(nested, 1)
  assert.ok(b.startsWith('<details>\n<summary>外</summary>') && b.includes('\n<details open class="in">'), '只开内层')
  assert.equal(close(open(nested, 1), 1), nested)
  // 两个并列 details（同一块源码）：序号 0/1 各写各的
  const two = '<details>\n<summary>一</summary>\n\n甲\n\n</details>\n\n<details>\n<summary>二</summary>\n\n乙\n\n</details>'
  assert.equal(scanDetailsTags(two).length, 2)
  const t1 = open(two, 1)
  assert.ok(t1.startsWith('<details>\n<summary>一</summary>') && t1.includes('<details open>\n<summary>二</summary>'))
  assert.equal(open(two, 0), '<details open>\n<summary>一</summary>\n\n甲\n\n</details>\n\n<details>\n<summary>二</summary>\n\n乙\n\n</details>')
}

// 4) 跳过注释、fenced code、行内代码、其它标签属性里的字面 <details>（DOM 里不是 details 元素）
{
  // 注释里的 <details>（含闭合/注释后真标签）
  const comment = '<!-- <details> 注释 -->\n<details>\n<summary>真</summary>\n\n正文\n\n</details>'
  const ct = scanDetailsTags(comment)
  assert.equal(ct.length, 1)
  assert.equal(ct[0]!.start, comment.indexOf('<details>\n<summary>真'))
  assert.equal(open(comment), comment.replace('<details>\n<summary>真', '<details open>\n<summary>真'))

  // fenced code（``` 与 ~~~，含空行）里的 <details> 不算；真标签在围栏后面
  const fenced = '<details>\n<summary>s</summary>\n\n```html\n<details>\n```\n\n~~~\n<details>\n~~~\n\n正文\n\n</details>'
  assert.equal(scanDetailsTags(fenced).length, 1)
  assert.equal(open(fenced), '<details open>\n<summary>s</summary>\n\n```html\n<details>\n```\n\n~~~\n<details>\n~~~\n\n正文\n\n</details>')

  // 行内代码（单/双反引号）里的 <details> 不算；同一行后面的真标签算
  const inline = '<details>\n<summary>s</summary>\n\n行内 `<details>` 和 ``<details>`` 字面\n\n正文\n\n</details>'
  assert.equal(scanDetailsTags(inline).length, 1)
  const inline2 = '前 `<details>` 后\n\n<details>\n<summary>s</summary>\n\n正文\n\n</details>'
  const it = scanDetailsTags(inline2)
  assert.equal(it.length, 1)
  assert.equal(it[0]!.start, inline2.lastIndexOf('<details>'))

  // 其它标签引号属性里的 <details> 不算（<div title="<details>">），属性里的 > 也不提前截断标签
  const attr = '<div title="<details>">x</div>\n\n<details>\n<summary>s</summary>\n\n正文\n\n</details>\n\n<div data-x="<details>"></div>'
  const at = scanDetailsTags(attr)
  assert.equal(at.length, 1)
  assert.equal(at[0]!.start, attr.indexOf('<details>\n<summary>s'))

  // 注释里的 <details> 不参与序号：注释后真 details 是 ord 0
  const withComment = '<!-- <details open> -->\n<details>\n<summary>s</summary>\n\n正文\n\n</details>'
  assert.equal(open(withComment, 0), '<!-- <details open> -->\n<details open>\n<summary>s</summary>\n\n正文\n\n</details>')
  // 脚本/样式原文里的字面 <details> 不算
  const script = '<details>\n<summary>s</summary>\n\n<script>const s = "<details>"</script>\n\n正文\n\n</details>'
  assert.equal(scanDetailsTags(script).length, 1)
  // 实体/反斜杠转义不是标签；双反斜杠里第二个被转义，`<details>` 仍是真标签
  assert.equal(scanDetailsTags('&lt;details&gt; and \\<details>').length, 0)
  assert.equal(scanDetailsTags('\\\\<details>').length, 1, '双反斜杠后 <details> 仍是真实开标签')
}

// 5) 光标位移：标签前不动；标签后随 ` open` 平移 5；标签内夹到新标签尾
{
  const src = '<details>\n<summary>标题</summary>\n\n内容一段\n\n</details>'
  const opened = open(src)
  assert.equal(detailsCaretAfter(src, opened, 0, 0), 0)
  const bodyAt = src.indexOf('内容')
  assert.equal(detailsCaretAfter(src, opened, 0, bodyAt), bodyAt + 5, '正文光标 +5')
  assert.equal(detailsCaretAfter(opened, src, 0, bodyAt + 5), bodyAt, '删 open 正文光标 -5')
  const inTag = src.indexOf('details')
  assert.equal(detailsCaretAfter(src, opened, 0, inTag), '<details open>'.length, '标签内夹到新标签尾')
  // 嵌套/第二个 details：只影响其后内容
  const nested = '<details>\n<summary>外</summary>\n\n<details>\n<summary>内</summary>\n\n内文\n\n</details>\n\n外文\n\n</details>'
  const n1 = open(nested, 1)
  const innerText = nested.indexOf('内文')
  const afterText = nested.indexOf('外文')
  assert.equal(detailsCaretAfter(nested, n1, 1, innerText), innerText + 5)
  assert.equal(detailsCaretAfter(nested, n1, 1, afterText), afterText + 5)
  assert.equal(detailsCaretAfter(nested, n1, 1, 0), 0)
}

console.log('details-source ok')
