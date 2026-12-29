import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo } from '/src/editor/history.ts'
import { scroller } from '/src/app/dom.ts'

// 由原生验收框架在隔离文稿中调用。每次操作回读整篇，防止只检查命中图附近而漏掉远处改动。
export async function run({ ck, wait, until, reset, activate, read, type }) {
  const original = await read()
  const { activeBlock, caretRaw } = editorState
  const scroll = scroller.scrollTop
  const url = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const inline = '![邻图](' + url + '){width=48}'
  const reference = '![目标][same]{width=64}'
  const html = '<img src="' + url + '" alt="原始标签" width="40">'
  const gap = '\r\n\r\n'
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(40)
  }
  async function check(expected, label) {
    const actual = await read()
    let i = 0
    while (i < actual.length && actual[i] === expected[i]) i++
    ck(actual === expected, label, [i, actual.slice(i, i + 80), expected.slice(i, i + 80)])
  }
  async function perform(index, selector, action, item = 0) {
    await editorState.v.scrollToBlock(index)
    await editorState.v.whenSettled()
    const query = '#content > .blk[data-index="' + index + '"] ' + selector
    if (selector.includes('mermaid')) {
      for (let n = 0; n < 80 && !document.querySelector(query); n++) await wait(50)
    }
    await until(query)
    const el = document.querySelectorAll(query)[item]
    if (!el) throw Error('缺少目标对象 ' + query + ' #' + item)
    const r = el.getBoundingClientRect()
    for (const name of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
      const Event = name === 'pointerdown' ? PointerEvent : MouseEvent
      el.dispatchEvent(new Event(name, {
        bubbles: true, cancelable: true, button: 0, detail: 1,
        clientX: r.left + Math.min(12, r.width / 2), clientY: r.top + r.height / 2,
      }))
    }
    if (selector.includes('td')) await wait(40)
    const button = await until('.object-tools [data-object-action="' + action + '"]')
    button.click()
    await settle()
  }
  try {
    const left = '开头😀'
    const middle = '甲' + html + '乙'
    const right = inline + '结尾' + gap + '[same]: ' + url
    const mixed = left + reference + middle + right
    await reset(mixed)
    await wait(100)
    const widths = [...editorState.v.nodeAt(0).querySelectorAll('img')].map(el => el.getBoundingClientRect().width)
    ck(widths.join(',') === '64,40,48', '同路径引用图、HTML 图和行内图各自的显示宽度', widths)
    const imageBottom = editorState.v.nodeAt(0).getBoundingClientRect().bottom
    const afterTop = editorState.v.nodeAt(1).getBoundingClientRect().top
    ck(afterTop >= imageBottom - 1, '图片解码后不会覆盖下一个块', [imageBottom, afterTop])
    for (const [item, token, prefix, suffix] of [
      [0, reference, left, middle + right],
      [1, html, left + reference + '甲', '乙' + right],
    ]) {
      for (const action of ['delete', 'duplicate']) {
        await reset(mixed)
        await perform(0, 'img', action, item)
        const label = '混排同路径图片 #' + item + ' ' + action
        await check(prefix + (action === 'delete' ? '' : token + token) + suffix, label)
        await doUndo()
        await settle()
        await check(mixed, label + ' 一步撤销')
      }
    }

    const head = Array.from({ length: 100 }, (_, i) => '段落😀' + i + '。' + '保留正文'.repeat(12) + gap).join('')
    const tail = gap + '  原有缩进' + gap + '尾段'.repeat(600)
    const nested = '> - 上项 ' + inline + '\r\n> - 下项😀' + inline + '　保留'
    await reset(head + nested + tail)
    await perform(100, 'img', 'delete', 1)
    await check(head + '> - 上项 ' + inline + '\r\n> - 下项😀　保留' + tail, '长文嵌套列表只删第二张图')

    for (const [kind, selector, block, action] of [
      ['缩进图', 'img', '   ' + inline, 'before'],
      ['带列宽表', 'tbody td', '  | 甲 | 乙 |\r\n|---|---|\r\n| 1 | 2 |\r\n<!-- mo-cols: 120,0 -->', 'duplicate'],
      ['思维导图', '.md-mermaid svg', '```mermaid\r\nmindmap\r\n  root((文章))\r\n    背景\r\n    结论\r\n```', 'after'],
    ]) {
      const raw = head + block + tail
      await reset(raw)
      await perform(100, selector, action)
      if (action === 'duplicate') {
        await check(head + block + gap + block + tail, kind + ' 复制保留首行缩进和列宽')
      } else {
        ck(document.activeElement === proxy.ta && proxy.ta.value === '\u200b' &&
          proxy.ta.selectionStart === 0 && proxy.ta.selectionEnd === 1, kind + ' 插段后选中占位')
        type('新段😀')
        await settle()
        const body = action === 'before' ? '新段😀' + gap + block : block + gap + '新段😀'
        await check(head + body + tail, kind + ' 插段输入保留两侧原文和 CRLF')
        await doUndo()
        await settle()
      }
      await doUndo()
      await settle()
      await check(raw, kind + ' 撤销完整恢复长文')
    }
  } finally {
    await reset(original)
    if (activeBlock >= 0 && activeBlock < editorState.v.metaCount()) await activate(activeBlock, caretRaw)
    scroller.scrollTop = scroll
  }
}
