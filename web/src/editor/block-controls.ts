import { content, scroller } from '../app/dom'
import { blockDropIndex } from '../block-move'
import { cur } from '../documents/session'
import type { ContextMenuItem } from '../ui'
import { KIND } from '../virtual'
import { moveBlock, type BlockAction } from './blocks'
import { ctxMenu } from './context-menu'
import { proxy } from './instance'
import { readOnly } from './modes'
import { selectionBlocks } from './selection-block'
import { editorState, selection } from './session'

function blockTarget(grip: HTMLElement) {
  const block = grip.closest<HTMLElement>('.blk')
  const index = Number(block?.dataset.index)
  const owner = cur()
  const meta = editorState.v.metaAt(index)
  if (!owner || !block || !meta || meta.front_matter) return null
  const visit = editorState.historyVisit
  const { rev, path } = owner
  const current = () => cur() === owner && owner.rev === rev && owner.path === path &&
    editorState.historyVisit === visit && editorState.viewMode !== 'source' &&
    !readOnly && !proxy.ime.isComposing && !editorState.srcComposing
  if (!current() || editorState.v.nodeAt(index) !== block) return null
  return { block, index, meta, current }
}

function openBlockMenu(grip: HTMLElement) {
  const target = blockTarget(grip)
  if (!target) return
  const { block, index, meta, current } = target
  const valid = () => current() && block.isConnected && editorState.v.nodeAt(index) === block
  const run = (action: BlockAction, to = index) => {
    if (valid()) void moveBlock(index, to, action)
  }
  const items: ContextMenuItem[] = []
  if ((meta.kind === KIND.PARAGRAPH || (meta.kind >= KIND.H1 && meta.kind <= KIND.H4)) &&
      !meta.has_media && !block.querySelector('img, .md-math, .md-mermaid')) {
    items.push({ label: '转换为', children: selectionBlocks.map(item =>
      ({ label: item.label, onPick: () => run(item.cmd) })) })
  }
  if (index > 0 && !editorState.v.metaAt(index - 1)?.front_matter)
    items.push({ label: '上移一段', hint: '⌥↑', onPick: () => run('move', index - 1) })
  if (index + 1 < editorState.v.metaCount())
    items.push({ label: '下移一段', hint: '⌥↓', onPick: () => run('move', index + 1) })
  if (items.length) items.push({ sep: true })
  items.push(
    { label: '上方插入段落', onPick: () => run('before') },
    { label: '下方插入段落', onPick: () => run('after') },
    { label: '复制一份', onPick: () => run('duplicate') },
    { sep: true },
    { label: '删除此块', onPick: () => run('delete') },
  )
  const menu = ctxMenu.get()
  menu.hide()
  const r = grip.getBoundingClientRect()
  const host = scroller.getBoundingClientRect()
  const x = r.left - host.left > 230 ? r.left - 214 : r.right + 6
  block.classList.add('block-picked')
  grip.setAttribute('aria-expanded', 'true')
  menu.setItems(items)
  menu.show(x, r.top - 6)
  menu.el.setAttribute('aria-label', '段落操作')
  const observer = new MutationObserver(() => {
    if (valid() && !menu.el.hidden &&
        menu.el.getAttribute('aria-label') !== '上下文菜单') return
    observer.disconnect()
    block.classList.remove('block-picked')
    grip.removeAttribute('aria-expanded')
    if (!valid()) menu.hide()
  })
  observer.observe(menu.el, { attributes: true, attributeFilter: ['hidden','aria-label'] })
  observer.observe(content, { childList: true })
}

function dragBlock(down: PointerEvent, grip: HTMLElement) {
  const target = blockTarget(grip)
  if (!target || down.button !== 0) return
  const { index, block, current } = target
  down.preventDefault()
  selection.dragSeq++
  selection.dragging = false
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const line = document.createElement('div')
  line.className = 'block-drop-line'
  let dragging = false
  let frame = 0
  let pointer = down
  const finish = () => {
    controller.abort()
    cancelAnimationFrame(frame)
    block.classList.remove('block-moving')
    line.remove()
  }
  const locate = () => {
    line.hidden = true
    const box = scroller.getBoundingClientRect()
    const { clientX: x, clientY: y } = pointer
    if (!current() || y < box.top || y > box.bottom || x < box.left || x > box.right) return null
    const count = editorState.v.metaCount()
    let closest = Infinity
    let slot = -1
    let top = 0
    // 已挂载节点的 DOM 顺序不一定与文档顺序一致，按屏幕中的段界选取最近落点。
    for (const el of content.querySelectorAll<HTMLElement>(':scope > .blk')) {
      const i = Number(el.dataset.index)
      const rect = el.getBoundingClientRect()
      const after = y > rect.top + rect.height / 2
      const edge = after ? rect.bottom : rect.top
      if (Math.abs(y - edge) >= closest) continue
      closest = Math.abs(y - edge)
      slot = i + Number(after)
      top = edge
    }
    if (slot < 0 || slot === 0 && editorState.v.metaAt(0)?.front_matter) return null
    const to = blockDropIndex(index, slot, count)
    if (to === null || (closest > 40 && slot > 0 && slot < count &&
      (top < box.top || top > box.bottom))) return null
    const col = content.getBoundingClientRect()
    Object.assign(line.style, { left: col.left + 16 + 'px', width: col.width - 32 + 'px',
      top: Math.max(box.top, Math.min(box.bottom - 3, top - 4)) + 'px' })
    line.hidden = false
    return to
  }
  const track = () => {
    frame = 0
    if (!current()) return finish()
    const r = scroller.getBoundingClientRect()
    const y = pointer.clientY
    if (pointer.clientX >= r.left && pointer.clientX <= r.right && y >= r.top && y <= r.bottom) {
      const dy = Math.min(0, y - r.top - 38) + Math.max(0, y - r.bottom + 38)
      if (dy) {
        scroller.scrollTop += Math.round(dy / 2)
        frame = requestAnimationFrame(track)
      }
    }
    locate()
  }
  window.addEventListener('pointermove', e => {
    if (e.pointerId !== down.pointerId) return
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return
      dragging = true
      block.classList.add('block-moving')
      document.body.append(line)
    }
    pointer = e
    if (!frame) frame = requestAnimationFrame(track)
  }, options)
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== down.pointerId) return
    pointer = e
    const to = dragging && current() ? locate() : null
    finish()
    if (to !== null) void moveBlock(index, to)
    else if (!dragging && current() && grip.isConnected) openBlockMenu(grip)
  }, options)
  window.addEventListener('blur', finish, options)
  window.addEventListener('pointercancel', finish, options)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish()
    }
  }, options)
}

export function wireBlockControls() {
  content.addEventListener('pointerdown', e => {
    const grip = (e.target as Element).closest<HTMLElement>('.blk-grip')
    if (grip) dragBlock(e, grip)
  })
  content.addEventListener('click', e => {
    const grip = (e.target as Element).closest<HTMLElement>('.blk-grip')
    if (grip && !e.detail) openBlockMenu(grip)
  })
}
