import { editorState } from '/src/editor/session.ts'
import { doUndo, doRedo } from '/src/editor/history.ts'
import { readOnly, setReadOnly } from '/src/editor/modes.ts'
import { scroller } from '/src/app/dom.ts'
import { cur } from '/src/documents/session.ts'

export async function run({ ck, wait, until, reset, activate, read }) {
  const original = await read()
  const owner = cur()
  const { activeBlock, caretRaw } = editorState
  const savedScroll = scroller.scrollTop
  const wasReadOnly = readOnly
  const url = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const token = '![山😀](' + url + ' "图题")'
  const pic = token + '{width=64}'
  const center = '<!-- mo-image:center -->'
  const right = '<!-- mo-image:right -->'
  const doc = image => '开头😀\n\n' + image + '\n\n结尾'
  const tools = '.object-tools[data-object="image"]'
  const settle = async () => {
    await editorState.lastEdit
    await editorState.v.whenSettled()
    await wait(45)
  }
  const check = async (expected, label) => {
    await settle()
    const actual = await read()
    ck(actual === expected, label, actual)
  }
  const img = index => until('#content .blk[data-index="' + index + '"] img[data-image-align]')
  const select = async el => {
    const r = el.getBoundingClientRect()
    for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: r.left + 2, clientY: r.top + 2,
    }))
    return until(tools)
  }
  const align = async side => {
    const bar = await select(await img(1))
    bar.querySelector('[data-image-align="' + side + '"]').click()
    await settle()
  }
  const position = async (index, side) => {
    const el = await img(index)
    const r = el.getBoundingClientRect()
    const box = el.closest('.blk').getBoundingClientRect()
    const left = r.left - box.left, right = box.right - r.right
    ck(el.dataset.imageAlign === side && (side === 'center' ? Math.abs(left - right) < 2 :
      side === 'right' ? right < left : left < right), '实际图片位置 ' + side, [left, right])
    return el
  }
  const resize = async (dx, cancel) => {
    const handle = await until('#img-handle')
    const start = handle.getBoundingClientRect().left
    const fire = (node, type, x) => node.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 5, button: 0, clientX: x,
    }))
    fire(handle, 'pointerdown', start)
    fire(window, 'pointermove', start + dx)
    await wait(25)
    const preview = (await img(1)).getBoundingClientRect().width
    fire(window, cancel ? 'pointercancel' : 'pointerup', start + dx)
    await settle()
    return preview
  }
  async function drag(from, to, after, useGrip, cancel = false) {
    const source = await img(from)
    const bar = await select(source)
    const handle = useGrip ? bar.querySelector('.image-grip') : source
    const block = editorState.v.nodeAt(to)
    const r = block.getBoundingClientRect()
    const data = new DataTransfer()
    const fire = (node, type) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data,
        clientX: r.left + 20, clientY: after ? r.bottom - 1 : r.top + 1 })
      node.dispatchEvent(event)
    }
    fire(handle, 'dragstart')
    ck(data.getData('application/x-mo-image') === String(from) && !data.getData('application/x-mo-block'),
      '使用独立图片拖动格式')
    fire(block, 'dragover')
    const line = document.querySelector('.image-drop-line')?.getBoundingClientRect()
    ck(line?.width > 0 && Math.abs(line.top - (after ? r.bottom : r.top)) < 3, '落点线贴合段落边界', line)
    if (!cancel) fire(block, 'drop')
    fire(handle, 'dragend')
    await settle()
    ck(!document.querySelector('.image-drop-line'), '结束或取消后移除落点线')
  }
  try {
    if (wasReadOnly) await setReadOnly(false)
    await reset(doc(pic))
    await position(1, 'left')
    await align('center')
    await check(doc(pic + center), '居中保留路径、图题和宽度')
    await position(1, 'center')
    await align('right')
    await check(doc(pic + right), '靠右替换原注释')
    await position(1, 'right')
    await align('left')
    await check(doc(pic), '靠左恢复原始 Markdown')
    await doUndo()
    await check(doc(pic + right), '一次撤销恢复靠右')
    await select(await position(1, 'right'))
    const preview = await resize(-36, true)
    ck(Math.abs(preview - 100) < 2 && (await img(1)).width === 64, '右对齐向左拉宽、取消回滚', preview)
    await check(doc(pic + right), '预览取消不写入')
    await resize(-36, false)
    await check(doc(token + '{width=100}' + right), '缩放保持 Markdown 和对齐')
    await doUndo()
    await check(doc(pic + right), '缩放一次撤销')
    const bar = await select(await img(1))
    bar.querySelector('[data-image-size="reset"]').click()
    await check(doc(token + right), '原尺寸仅移除宽度')
    await doUndo()
    await check(doc(pic + right), '恢复指定宽度')
    await drag(1, 2, true, false, true)
    await check(doc(pic + right), '取消移动不修改正文')
    await drag(1, 2, true, true)
    const end = '开头😀\n\n结尾\n\n' + pic + right
    await check(end, '拖动手柄移到文末')
    await position(2, 'right')
    ck(editorState.activeBlock === 2,'下拖后焦点随图而不是原段', editorState.activeBlock)
    await doUndo()
    await check(doc(pic + right), '移动一次撤销')
    await doRedo()
    await check(end, '移动重做')
    await drag(2, 0, false, false)
    await check(pic + right + '\n\n开头😀\n\n结尾', '直接拖动图片至文首')
    ck(editorState.activeBlock === 0,'上拖后焦点随图而不是原段',editorState.activeBlock)
    const first = await img(0)
    const clickFrom = first.getBoundingClientRect()
    const last = editorState.v.nodeAt(2)
    const dest = last.getBoundingClientRect()
    const mouse = (el, type, x, y) => el.dispatchEvent(new MouseEvent(type, {
      bubbles:true, cancelable:true, button:0, buttons:type==='mouseup'?0:1, clientX:x, clientY:y
    }))
    mouse(first,'mousedown',clickFrom.left+12,clickFrom.top+10)
    mouse(last,'mousemove',dest.left+20,dest.bottom-2)
    ck(!!document.querySelector('.image-drop-line'),'真实鼠标路径显示拖放落点')
    mouse(last,'mouseup',dest.left+20,dest.bottom-2)
    await check(end,'无需原生拖放事件也能移动图片')
    for (const mixed of [pic + pic, '说明' + pic + '正文', '> ' + pic]) {
      await reset(doc(mixed))
      const el = await until('#content .blk[data-index="1"] img')
      await wait(55)
      const controls = await select(el)
      ck(!el.draggable && !controls.querySelector('.image-grip, [data-image-align]') &&
        !document.getElementById('img-handle') && !!controls.querySelector('.image-layout-hint'), '混排不允许整段排版或拖动')
      await check(doc(mixed), '混排无副作用')
    }
    await reset(doc(pic))
    const stale = (await select(await img(1))).querySelector('[data-image-align="right"]')
    await setReadOnly(true)
    stale.click()
    await check(doc(pic), '只读后旧工具条失效')
  } finally {
    if (cur() === owner) {
      if (readOnly) await setReadOnly(false)
      await reset(original)
      if (activeBlock >= 0 && activeBlock < editorState.v.metaCount()) await activate(activeBlock, caretRaw)
      if (wasReadOnly) await setReadOnly(true)
      scroller.scrollTop = savedScroll
    }
  }
}
