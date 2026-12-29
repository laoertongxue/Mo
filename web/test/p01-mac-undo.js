import { cur } from '/src/documents/session.ts'
import { saveTab } from '/src/documents/save.ts'
import { editorState, editTail, selection } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'

export async function run({ ck, wait, reset, activate, read, type }) {
  const tab = cur()
  const ta = proxy.ta
  const v = editorState.v
  const settle = async () => {
    await editTail.get(tab.id)
    await editorState.lastEdit
    await v.whenSettled()
    await wait(60)
    if (cur() !== tab) throw Error('意外切换文稿')
  }
  const key = (key, opts) => ta.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.toLowerCase() === 'z' ? 'KeyZ' : key, bubbles: true, cancelable: true, ...opts,
  }))
  const undo = () => key('z', { metaKey: true })
  const redo = () => key('Z', { metaKey: true, shiftKey: true })
  const expect = async (label, text, index, src, raw) => {
    await settle()
    const actual = await read()
    ck(actual === text, label + ' · 全文', [actual, text])
    const norm = src.replaceAll('\r\n', '\n')
    const pos = src.slice(0, raw).replaceAll('\r\n', '\n').length
    ck(editorState.activeBlock === index && editorState.activeRaw === src &&
      editorState.caretRaw === raw && !selection.spanSel && ta.value === norm &&
      ta.selectionStart === pos && ta.selectionEnd === pos, label + ' · 段落和插入点',
      [editorState.activeBlock, editorState.activeRaw, editorState.caretRaw, ta.value, ta.selectionStart, ta.selectionEnd])
  }
  const dragDown = () => {
    const grip = v.nodeAt(0).querySelector('.blk-grip')
    const target = v.nodeAt(1).getBoundingClientRect()
    const pointer = (node, kind, y) => node.dispatchEvent(new PointerEvent(kind, {
      pointerId: 7, button: 0, clientX: target.left + 30, clientY: y, bubbles: true, cancelable: true,
    }))
    pointer(grip, 'pointerdown', grip.getBoundingClientRect().top + 5)
    pointer(window, 'pointermove', target.bottom - 1)
    pointer(window, 'pointerup', target.bottom - 1)
  }

  const src = '安排送检，等待回执。'
  const at = '安排送检，'.length
  const doc = src + '\n\n样衣留档。\n\n- 裁剪'
  const moved = '样衣留档。\n\n' + src + '\n\n- 裁剪'
  await reset(doc)
  await activate(0, at)
  dragDown()
  await expect('拖过样衣留档', moved, 1, src, at)
  ck(await saveTab(tab, false), '移位后保存临时文稿')
  undo()
  await expect('保存后 Cmd+Z 回到原段', doc, 0, src, at)
  redo()
  await expect('Cmd+Shift+Z 跟到下移后的段落', moved, 1, src, at)
  undo()
  type('9')
  await expect('撤销立即输入 9 不破坏列表', doc.replace('等待', '9等待'), 0, src.replace('等待', '9等待'), at + 1)
  ck(await saveTab(tab, false), '续写后保存临时文稿')
  undo()
  await expect('保存后只撤销 9', doc, 0, src, at)

  // 光标原先在列表中，直接操作另一段的把手，不能借用列表的偏移。
  await activate(2, 3)
  dragDown()
  await expect('非活动段下拖后落到该段开头', moved, 1, src, 0)
  undo()
  type('9')
  await expect('非活动段撤销立即输入不串到列表', '9' + doc, 0, '9' + src, 1)

  // 段内和段间均有 CRLF。重复段落用于排除按内容搜索定位。
  const left = '核对\r\n👩‍🔬'
  const body = left + '回执。'
  const gap = '\r\n\r\n'
  const parts = [body, '样衣留档。', body, '- 裁剪']
  const original = parts.join(gap)
  const reordered = [body, body, parts[1], parts[3]].join(gap)
  await reset(original)
  await activate(2, left.length)
  key('ArrowUp', { altKey: true })
  type('甲')
  const typed = left + '甲回执。'
  await expect('上移立即续写 emoji 后方', [body, typed, parts[1], parts[3]].join(gap), 1, typed, left.length + 1)
  undo()
  undo()
  await expect('连续撤销续写和移位', original, 2, body, left.length)
  redo()
  type('乙')
  const again = left + '乙回执。'
  await expect('重做立即续写第二个同文段', [body, again, parts[1], parts[3]].join(gap), 1, again, left.length + 1)
  undo()
  await expect('单次撤销只去掉重做后的续写', reordered, 1, body, left.length)
  undo()
  type('9')
  await expect('撤销上移立即续写保留 CRLF', [body, parts[1], left + '9回执。', parts[3]].join(gap),
    2, left + '9回执。', left.length + 1)
}
