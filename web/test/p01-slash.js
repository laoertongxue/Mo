import { caretEl, scroller } from '/src/app/dom.ts'
import { slashMenu } from '/src/editor/completion.ts'
import { continueAtEnd } from '/src/editor/document-end.ts'
import { proxy } from '/src/editor/instance.ts'
import { editorState } from '/src/editor/session.ts'
import { BLOCK_COMMANDS } from '/src/paragraph.ts'
import { diagrams } from '/src/writing.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const menu = slashMenu.el
  const ta = proxy.ta
  const root = document.documentElement
  const before = {
    text: await read(), block: editorState.activeBlock, caret: editorState.caretRaw,
    range: [ta.selectionStart, ta.selectionEnd, ta.selectionDirection],
    tail: editorState.atDocumentEnd, scroll: scroller.scrollTop, focus: document.activeElement,
    sidebar: root.dataset.sidebar, width: root.dataset.pageWidth, saved: sessionStorage.getItem('mo-page-width'),
  }
  const key = (key, code = key) => !ta.dispatchEvent(new KeyboardEvent('keydown', {
    key, code, bubbles: true, cancelable: true,
  }))
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(65)
  }
  const layout = async (sidebar, width) => {
    if (root.dataset.sidebar !== sidebar) document.querySelector('#icon-sidebar').click()
    if (root.dataset.pageWidth !== width) {
      const more = document.querySelector('#icon-more')
      const panel = document.querySelector('#more-menu')
      if (panel.hidden) more.click()
      const option = await until('#more-menu [data-width="' + width + '"]')
      option.click()
      if (!panel.hidden) more.click()
    }
    await wait(90)
    ck(root.dataset.sidebar === sidebar && root.dataset.pageWidth === width,
      'slash layout ' + width + ' sidebar ' + sidebar, { width: root.dataset.pageWidth, sidebar: root.dataset.sidebar })
  }
  const selected = (cmd, label) => {
    const active = menu.querySelectorAll('[aria-selected="true"]')
    const row = active[0]?.getBoundingClientRect()
    const box = menu.getBoundingClientRect()
    ck(!menu.hidden && active.length === 1 && menu.querySelectorAll('.on').length === 1 &&
      active[0].classList.contains('on') && active[0].dataset.cmd === cmd && slashMenu.current()?.cmd === cmd &&
      row.height > 0 && row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && document.activeElement === ta,
      'slash ' + label, { cmd, shown: active[0]?.dataset.cmd, row, box, scroll: menu.scrollTop })
  }
  const anchored = (label, above = false) => {
    const caret = caretEl.getBoundingClientRect()
    const box = menu.getBoundingClientRect()
    const left = Math.max(8, Math.min(caret.left, innerWidth - box.width - 8))
    const gap = above ? caret.top - box.bottom : box.top - caret.bottom
    ck(caret.height > 0 && box.height > 0 && Math.abs(box.left - left) < 2 && Math.abs(gap - 6) < 2 &&
      box.top >= 7 && box.bottom <= innerHeight - 7 && box.left >= 7 && box.right <= innerWidth - 7,
      'slash ' + label, { caret, box, gap })
  }
  try {
    await layout('0', 'default')
    await reset('')
    await continueAtEnd()
    type('/')
    anchored('empty first paint')
    selected('h1', 'empty first visible option')
    const names = [...menu.querySelectorAll('.slash-group-title')].map(el => el.textContent)
    const commands = [...menu.querySelectorAll('[role="option"]')].map(el => el.dataset.cmd)
    const expected = [...BLOCK_COMMANDS, ...diagrams].map(item => item.cmd).concat(['image','link','toc'])
    ck(names.join() === '基础,插入,图表' && commands.length === expected.length &&
      expected.every(id => commands.includes(id)) && menu.scrollTop === 0, 'slash groups and all commands', names)
    ck(key('ArrowDown'), 'slash down before first edit returns')
    await settle()
    anchored('empty after mount')
    selected('h2', 'first edit keeps keyboard choice')
    key('Enter')
    await settle()
    ck(menu.hidden && (await read()).trimEnd() === '##', 'slash Enter executes visible heading', await read())

    await layout('1', 'wide')
    await reset('前文\n\n原段')
    await activate(1, 0)
    type('/')
    await settle()
    anchored('existing paragraph with sidebar and wider page')
    selected('h1', 'reopen at top')
    const top = scroller.scrollTop
    key('ArrowUp')
    selected(commands.at(-1), 'up wraps to last')
    ck(menu.scrollTop > 0 && scroller.scrollTop === top, 'slash scroll stays inside menu')
    key('ArrowDown')
    selected('h1', 'down wraps to first')
    key('ArrowUp')
    type('标题')
    await settle()
    selected('h1', 'filter returns to first')
    ck(menu.scrollTop === 0 && menu.querySelectorAll('button').length === 6, 'slash filtered headings')
    key('ArrowDown')
    key('Unidentified', 'Enter')
    await settle()
    ck(await read() === '前文\n\n## 原段', 'slash WebKit Enter preserves adjacent text', await read())

    await layout('0', 'full')
    await reset('正文')
    const bounds = scroller.getBoundingClientRect()
    const clientX = Math.floor(bounds.right - 68), clientY = Math.floor(bounds.bottom - 28)
    document.elementFromPoint(clientX, clientY)?.dispatchEvent(new MouseEvent('mousedown', {
      clientX, clientY, bubbles: true, cancelable: true,
    }))
    await wait(65)
    ck(editorState.atDocumentEnd && await read() === '正文', 'slash click below final paragraph')
    type('/')
    anchored('pending last paragraph first paint')
    selected('h1', 'pending last paragraph first option')
    await settle()
    anchored('last paragraph after mount on full page')
    key('ArrowUp')
    key('Escape')
    await settle()
    ck(menu.hidden && await read() === '正文\n\n/', 'slash Escape keeps literal slash', await read())
    type('表格')
    await settle()
    selected('table', 'Chinese table keyword')
    key('Enter')
    await settle()
    const table = await read()
    ck(menu.hidden && /^正文\n\n\|  \|  \|  \|/.test(table) && !table.includes('/表格'),
      'slash table inserted at document end', table)

    await reset('')
    type('/思维导图')
    selected('mermaid-mindmap', 'Chinese mindmap keyword')
    key('Tab')
    await settle()
    const map = await read()
    ck(menu.hidden && map.startsWith('```mermaid\nmindmap\n'), 'slash quick Tab executes mindmap', map)

    await reset('# 复盘\n\n')
    await continueAtEnd()
    type('/目录')
    await settle()
    selected('toc','目录关键词')
    key('Enter')
    await settle()
    try { await until('#content .toc-live') }
    catch { throw Error('目录未渲染 ' + JSON.stringify([await read(),editorState.activeRaw,editorState.v.nodeAt(1)?.innerHTML])) }
    ck(await read() === '# 复盘\n\n[[toc]]' && document.querySelector('.toc-live').textContent.includes('复盘'),
      'P1-06 真实目录和标题跳转入口', await read())

    await reset('')
    type('/链接')
    await settle()
    selected('link', '链接关键词')
    key('Enter')
    const field = await until('.modal-back input')
    field.value = 'https://example.org/note'
    document.querySelector('.modal-back .confirm-action').click()
    const label = await until('.modal-back input')
    label.value = '参考资料'
    document.querySelector('.modal-back .confirm-action').click()
    await wait(50)
    await settle()
    ck(await read() === '[参考资料](https://example.org/note)' &&
      document.querySelector('#content a')?.textContent === '参考资料', 'P1-06 链接写回与显示', await read())

    // 测试只替换系统文件选择器的返回值，存图、解析、受限本地读取均通过真实 IPC。
    await reset('')
    type('/图片')
    await settle()
    selected('image', '图片关键词')
    const prevClick = HTMLInputElement.prototype.click
    try {
      let first = true
      HTMLInputElement.prototype.click = function() {
        if (this.type !== 'file') return prevClick.call(this)
        if (first) { first = false; this.dispatchEvent(new Event('cancel')); return }
        const buffer = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), c => c.charCodeAt(0))
        const dt = new DataTransfer()
        dt.items.add(new File([buffer], '示例.gif', {type:'image/gif'}))
        this.files = dt.files
        this.dispatchEvent(new Event('change'))
      }
      key('Enter')
      await wait(30)
      ck(await read() === '/图片', 'P1-06 选择图片取消不改稿')
      const { applySlashCommand } = await import('/src/editor/completion.ts')
      await applySlashCommand('image', {start:0, query:'图片'})
      await settle()
      const img = await until('#content .blk img')
      for (let n=0;n<50 && !img.naturalWidth;n++) await wait(20)
      ck((await read()).startsWith('![示例](') && img.naturalWidth === 1, 'P1-06 本地图片保存及渲染', await read())
    } finally { HTMLInputElement.prototype.click = prevClick }
    await reset(Array.from({ length: 100 }, (_, i) => '段落' + i).join('\n\n'))
    await activate(60, 0)
    scroller.scrollTop += caretEl.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 65
    await wait(75)
    type('/')
    await settle()
    anchored('near viewport bottom flips upward', true)
    selected('h1', 'upward menu first option')
    type('不存在的命令')
    await settle()
    ck(menu.hidden && (await read()).includes('/不存在的命令段落60'), 'slash no match leaves text untouched')
  } finally {
    slashMenu.hide()
    await editorState.lastEdit?.catch(() => {})
    await layout(before.sidebar, before.width)
    if (before.saved === null) sessionStorage.removeItem('mo-page-width')
    else sessionStorage.setItem('mo-page-width', before.saved)
    await reset(before.text)
    if (before.tail) {
      await activate(editorState.v.metaCount() - 1, 0)
      await continueAtEnd()
    } else if (before.block >= 0) {
      await activate(before.block, before.caret)
      ta.setSelectionRange(...before.range)
    }
    scroller.scrollTop = before.scroll
    before.focus?.focus({ preventScroll: true })
    await wait(50)
    slashMenu.hide()
    ck(await read() === before.text && menu.hidden, 'slash restore document and close menu')
  }
}
