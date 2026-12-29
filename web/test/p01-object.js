import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { setViewMode } from '/src/editor/source.ts'
import { readOnly, setReadOnly } from '/src/editor/modes.ts'
import { scroller, srcMode } from '/src/app/dom.ts'
import { saveTab } from '/src/documents/save.ts'
import { cur } from '/src/documents/session.ts'
import { createEmptyTab } from '/src/documents/open.ts'
import { closeTab, gotoTab } from '/src/documents/tabs.ts'

export async function run({ ck, wait, until, reset, activate, read, type }) {
  const original = await read()
  const owner = cur()
  const { activeBlock, caretRaw, viewMode } = editorState
  const initialScroll = scroller.scrollTop
  const wasReadOnly = readOnly
  const picture = '![图](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==){width=64}'
  const table = '| 甲 | 乙 |\n|---|---|\n| 一 | 二 |'
  const graph = '```mermaid\nflowchart LR\n A[收稿] --> B[校对]\n```'
  const selectors = { image: 'img', table: 'tbody td', diagram: '.md-mermaid svg' }
  const bar = () => document.querySelector('.object-tools')
  const action = name => bar()?.querySelector(`[data-object-action="${name}"]`)
  const mouse = (el, kind, detail = 1) => {
    const r = el.getBoundingClientRect()
    const Event = kind === 'pointerdown' ? PointerEvent : MouseEvent
    el.dispatchEvent(new Event(kind, {
      bubbles: true, cancelable: true, button: 0, detail,
      clientX: r.left + Math.min(16, r.width / 2), clientY: r.top + r.height / 2,
    }))
  }
  const click = el => {
    mouse(el, 'pointerdown')
    mouse(el, 'mousedown')
    mouse(el, 'mouseup')
    mouse(el, 'click')
  }
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(35)
  }
  async function pick(kind, i = 1, item = 0) {
    const selector = `#content > .blk[data-index="${i}"] ${selectors[kind]}`
    if (kind === 'diagram') {
      for (let j = 0; j < 80 && !document.querySelector(selector); j++) await wait(50)
    }
    await until(selector)
    const el = document.querySelectorAll(selector)[item]
    click(el)
    if (kind === 'table') await wait(40)
    return el
  }
  async function perform(name) {
    const control = action(name)
    if (!control) throw Error('缺少对象操作 ' + name)
    click(control)
    await settle()
  }
  const checkRaw = async (expected, label) => {
    const raw = await read()
    ck(raw === expected, label, raw)
  }
  let guest
  try {
    if (wasReadOnly) await setReadOnly(false)
    if (viewMode !== 'wysiwyg') await setViewMode('wysiwyg')
    for (const [kind, src] of Object.entries({ image: picture, table, diagram: graph })) {
      const doc = '上文😀\n\n' + src + '\n\n下文'
      await reset(doc)
      const rev = owner.rev
      const el = await pick(kind)
      const frame = el.closest('.object-selected')
      const r = bar()?.getBoundingClientRect()
      ck(!!frame && getComputedStyle(frame).outlineStyle === 'solid' && bar()?.dataset.object === kind &&
        r?.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 &&
        ['before','after','duplicate','delete'].every(action) && editorState.viewMode === 'wysiwyg' && owner.rev === rev,
        kind + ' selects without editing and shows an on-screen toolbar', r)
      if (kind === 'image') ck(!!document.getElementById('img-handle'), 'image retains resize handle')
      if (kind === 'diagram') {
        const zoom = frame?.querySelector('.diagram-zoom')
        for (const pressed of ['true','false']) {
          mouse(el, 'dblclick', 2)
          await wait(35)
          ck(zoom?.getAttribute('aria-pressed') === pressed && editorState.viewMode === 'wysiwyg' &&
            owner.rev === rev && await read() === doc, 'double click diagram toggles preview ' + pressed)
        }
      }
      await perform('duplicate')
      await checkRaw('上文😀\n\n' + src + '\n\n' + src + '\n\n下文', kind + ' duplicates original markup')
      await doUndo()
      await settle()
      await checkRaw(doc, kind + ' one undo restores duplication')
      await pick(kind)
      await perform('delete')
      await checkRaw('上文😀\n\n下文', kind + ' delete preserves adjacent paragraphs')
      await doUndo()
      await settle()
      await checkRaw(doc, kind + ' one undo restores deletion')
      await doRedo()
      await checkRaw('上文😀\n\n下文', kind + ' redo deletes only the object')
      await doUndo()
      await settle()
      for (const side of ['before', 'after']) {
        await pick(kind)
        await perform(side)
        ck(document.activeElement === proxy.ta && editorState.activeBlock === (side === 'before' ? 1 : 2) &&
          proxy.ta.value === '\u200b' && proxy.ta.selectionStart === 0 && proxy.ta.selectionEnd === 1,
          kind + ' new paragraph is ready for input ' + side, editorState.activeBlock)
        {
          await saveTab(owner, false)
          await settle()
          ck(!owner.dirty && !(await read()).includes('\u200b'), kind + ' 空段保存后去除占位符 ' + side, await read())
        }
        type('补充说明')
        await settle()
        const middle = side === 'before' ? '补充说明\n\n' + src : src + '\n\n补充说明'
        await checkRaw('上文😀\n\n' + middle + '\n\n下文', kind + ' writes on the correct side ' + side)
        await doUndo()
        await doUndo()
        await settle()
        await checkRaw(doc, kind + ' undo typing and paragraph ' + side)
      }
    }

    await reset('段首' + picture + '中间' + picture + '段尾')
    await pick('image', 0, 1)
    await perform('delete')
    await checkRaw('段首' + picture + '中间段尾', 'second same-path image deletes in isolation')
    await doUndo()
    await settle()
    await pick('image', 0)
    click(editorState.v.nodeAt(0).querySelector('p'))
    await wait(50)
    ck(!bar() && !document.getElementById('img-handle') && document.activeElement === proxy.ta, 'body click releases image selection')
    await reset(table)
    await pick('table', 0, 1)
    ck(document.activeElement === proxy.ta && !!editorState.v.nodeAt(0).querySelector('tbody td:last-child.md-cell'),
      'table click keeps the cell caret')
    proxy.ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await settle()
    const added = await read()
    ck(added === table + '\n|  |  |' && !!editorState.v.nodeAt(0).querySelector('tbody tr:last-child td:first-child.md-cell'),
      'last cell Tab appends and enters the new row', added)
    type('9')
    await settle()
    ck(/^\|\s*9\s*\|\s*\|$/.test((await read()).split('\n').at(-1)), 'Tab input reaches first column', await read())
    await doUndo()
    await checkRaw(added, 'undo only the new cell input')

    await reset('说明\n\n' + graph)
    await pick('diagram')
    action('edit')?.click()
    for (let n = 0; n < 60 && document.activeElement !== srcMode; n++) await wait(25)
    ck(editorState.viewMode === 'split' && document.activeElement === srcMode &&
      srcMode.value.slice(srcMode.selectionStart).startsWith('flowchart') && !bar(), 'explicit edit focuses diagram source')
    await setViewMode('wysiwyg')
    await reset('说明\n\n' + picture)
    await pick('image')
    const stale = action('delete')
    await setReadOnly(true)
    await wait(20)
    stale?.click()
    await pick('image')
    ck(readOnly && !bar() && !document.getElementById('img-handle'), 'read only dismisses and blocks object actions')
    await checkRaw('说明\n\n' + picture, 'read only rejects retained delete')
    await setReadOnly(false)
    await settle()
    await pick('image')
    const previous = action('duplicate')
    guest = (await createEmptyTab()).tab
    previous?.click()
    await settle()
    ck(!bar() && !guest.dirty && !document.getElementById('img-handle'), 'switching tabs invalidates toolbar')
    await gotoTab(owner.id)
    previous?.click()
    await settle()
    await checkRaw('说明\n\n' + picture, 'old button remains inert on return')
  } finally {
    if (readOnly) await setReadOnly(false)
    if (cur() !== owner) await gotoTab(owner.id)
    if (guest && !guest.dirty) await closeTab(guest.id)
    if (editorState.viewMode !== 'wysiwyg') await setViewMode('wysiwyg')
    await reset(original)
    if (activeBlock >= 0 && activeBlock < editorState.v.metaCount()) await activate(activeBlock, caretRaw)
    if (viewMode !== 'wysiwyg') await setViewMode(viewMode)
    if (wasReadOnly) await setReadOnly(true)
    scroller.scrollTop = initialScroll
  }
}
