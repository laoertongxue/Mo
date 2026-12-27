export const cases = {
  meta: '---\ntitle: "墨：嵌套"\ntags: [中文, demo]\n---\n\n# 起始 𠮷 👩‍💻',
  inline:
    '正文 **加粗与 *斜体* 及 [链接](https://example.org/a(b))**、~~删除~~、==高亮==、[[笔记|别名]] 和 $x^2+y^2$。',
  quote: '> 引用一\n>\n> > 深层引用 **加粗**\n> >\n> > 1. 有序\n> >    - [x] 项目\n> >      - 深层列表',
  list: '1. 第一层\n   1. 第二层\n      - [ ] 任务\n        - [x] 已完成\n\n          混排 **强调**\n2. 第二项',
  table:
    '| 项目 | 表达式 | 列 |\n|:---|:---:|---:|\n| A\\|B | `a\\|b` | **汉字** |\n| 行 | [链接](https://example.org) | 1 |',
  nestedTable: '> | 列一 | 列二 |\n> | --- | --- |\n> | 甲 | 乙 |',
  code: '````markdown\n# 代码标题\n```js\n**代码内** ==高亮== [[链接]] $x$\n```\n````',
  inlineCode: '前缀 ``a`b **literal** [[原文]] ==原文==`` 后缀。\\*原样\\* &amp; &lt;标签&gt;',
  fence: '- 列表项\n\n  ~~~python\n  print("列表中")\n  ~~~\n\n- 收尾',
  math: '$$\nE=mc^2\n$$',
  diagram: '```mermaid\nflowchart LR\n A[清晨] --> B[夜晚]\n```',
  html: '<details><summary>说明</summary><p>内容 &amp; 字符</p></details>',
  refs: '示例 [参考][demo] 和脚注[^注1]。\n\n[demo]: https://example.org "参考标题"\n\n[^注1]: 第一行\n\n    第二行 **加粗**',
  space: '硬换行  \n下一行\\\n第三行\n\n---\n\n## 收尾\n\n终点保留。',
}
