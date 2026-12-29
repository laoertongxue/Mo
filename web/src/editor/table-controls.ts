import { content, scroller } from '../app/dom'
import { cur } from '../documents/session'
import { editorState, selection } from './session'
import { proxy } from './instance'
import { readOnly } from './modes'
import type { AxisEdit, TableAxis } from './table-tools'
import './table-controls.css'

type Apply = (edit: AxisEdit) => void
const names = { row: '行', col: '列' }

function box(el: HTMLElement, x: number, y: number, w: number, h: number) {
  Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
}

function button(text: string, title: string, action: string) {
  const b = document.createElement('button')
  b.type = 'button'
  b.dataset.tableAction = action
  b.textContent = text
  b.title = title
  b.setAttribute('aria-label', title)
  return b
}

function cellOf(table: HTMLTableElement, target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest('.col-resize')) return
  const cell = target.closest<HTMLTableCellElement>('th,td')
  if (cell?.closest('table') === table) return cell
}

function editable(table: HTMLTableElement) {
  return !readOnly && !editorState.srcComposing && !proxy.ime.isComposing && editorState.viewMode !== 'source' &&
    !selection.dragging && !selection.spanSel && !table.hasAttribute('data-multi-cell')
}

// 只为鼠标所在的表创建一组浮层，不向正文插入按钮、文字或可选节点。
export function wireTableControls(apply: (table: HTMLTableElement, index: number, edit: AxisEdit) => void) {
  let active = false
  content.addEventListener('pointermove', e => {
    if (e.buttons || e.pointerType === 'touch' || active || !(e.target instanceof Element)) return
    const table = e.target.closest<HTMLTableElement>('table[data-axis-ready]')
    if (!table) return
    const cell = cellOf(table, e.target)
    if (!cell || !editable(table)) return
    const index = Number(table.parentElement?.dataset.index)
    if (editorState.v.nodeAt(index) !== table.parentElement || !cur()) return
    active = true
    show(table, cell, edit => apply(table, index, edit), () => { active = false })
  })
}

function show(table: HTMLTableElement, initial: HTMLTableCellElement, apply: Apply, release: () => void) {
  const owner = cur()
  const block = table.parentElement
  if (!owner || !block) return release()
  const index = Number(block.dataset.index)
  const { rev, path } = owner
  const { viewMode, historyVisit } = editorState
  const controller = new AbortController()
  const { signal } = controller
  const current = () => !signal.aborted && editable(table) && owner === cur() && rev === owner.rev &&
    path === owner.path && historyVisit === editorState.historyVisit && viewMode === editorState.viewMode &&
    table.isConnected && table.parentElement === block && Number(block.dataset.index) === index &&
    editorState.v.nodeAt(index) === block
  const root = document.createElement('div')
  root.className = 'table-controls'
  root.onmousedown = e => e.preventDefault()
  const marker = document.createElement('div')
  marker.className = 'table-drop'
  marker.hidden = true
  const menu = document.createElement('div')
  menu.className = 'table-axis-menu'
  menu.hidden = true
  root.append(marker, menu)
  const bounds = table.getBoundingClientRect()
  const host = scroller.getBoundingClientRect()
  const top = Math.max(host.top, bounds.top), bottom = Math.min(host.bottom, bounds.bottom)
  const left = Math.max(host.left, bounds.left), right = Math.min(host.right, bounds.right)
  const bar = document.querySelector('.object-tools[data-object="table"]:not([hidden])')?.getBoundingClientRect()
  const roomBelow = bounds.bottom + 21 <= host.bottom && !(bar && bar.top >= bounds.bottom && bar.top < bounds.bottom + 21)
  // 表后已有 22px 留白。对象条占用下沿或长表跨屏时，用可见行交界两侧的内边距。
  const seam = bounds.bottom + 7 <= host.bottom ? bounds.bottom :
    cellOf(table, document.elementFromPoint((left + right) / 2, bottom - 8))?.getBoundingClientRect().top
  const last = { row: table.rows.length - 1, col: table.rows[0].cells.length - 1 }
  let cell = initial
  let row = 0, col = 0
  let drag: { axis: TableAxis; id: number; x: number; y: number; moved: boolean; to?: number } | undefined
  const pinned = () => !!drag || !menu.hidden
  const close = () => {
    if (signal.aborted) return
    controller.abort()
    observer.disconnect()
    resize.disconnect()
    root.remove()
    release()
  }
  const checkPosition = () => {
    if (!current()) return close()
    const rect = table.getBoundingClientRect()
    if (rect.x !== bounds.x || rect.y !== bounds.y || rect.width !== bounds.width || rect.height !== bounds.height) close()
  }
  const resize = new ResizeObserver(checkPosition)
  resize.observe(scroller)
  resize.observe(table)
  const observer = new MutationObserver(checkPosition)
  observer.observe(content, { childList: true })
  observer.observe(block, { childList: true, attributes: true, attributeFilter: ['data-index', 'style'] })
  observer.observe(proxy.ta, { attributes: true, attributeFilter: ['readonly'] })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-view'] })

  function commit(edit: AxisEdit) {
    if (current()) apply(edit)
    close()
  }

  function mark(axis: TableAxis, edge: number) {
    marker.hidden = false
    if (axis === 'row') box(marker, left, edge - 1, right - left, 2)
    else box(marker, edge - 1, top, 2, bottom - top)
  }

  function preview(edit: AxisEdit) {
    const vertical = edit.axis === 'row'
    const from = vertical ? row : col
    const target = edit.kind === 'move' ? table.rows[vertical ? edit.to : row].cells[vertical ? col : edit.to] : cell
    const r = target.getBoundingClientRect()
    if (edit.kind === 'delete') {
      marker.hidden = false
      marker.classList.add('deleting')
      if (vertical) box(marker, left, r.top, right - left, r.height)
      else box(marker, r.left, top, r.width, bottom - top)
    } else mark(edit.axis, vertical ? (edit.to > from ? r.bottom : r.top) : (edit.to > from ? r.right : r.left))
  }

  function clearPreview() {
    marker.hidden = true
    marker.classList.remove('deleting')
  }

  function openMenu(axis: TableAxis, handle: HTMLButtonElement) {
    if (!current() || !menu.hidden) return close()
    const vertical = axis === 'row'
    const from = vertical ? row : col
    const first = vertical ? 1 : 0
    const title = document.createElement('strong')
    title.textContent = handle.title.split('，')[0]
    menu.append(title)
    function add(label: string, edit: AxisEdit, enabled = true) {
      const b = button(label, label, edit.kind)
      b.disabled = !enabled
      b.onclick = () => commit(edit)
      b.onpointerenter = () => { if (enabled) preview(edit) }
      b.onpointerleave = clearPreview
      menu.append(b)
    }
    const pos = { axis, row, col }
    add(vertical ? '在上方插入行' : '在左侧插入列', { ...pos, kind: 'insert', to: from }, from >= first)
    add(vertical ? '在下方插入行' : '在右侧插入列', { ...pos, kind: 'insert', to: from + 1 })
    add(vertical ? '向上移动' : '向左移动', { ...pos, kind: 'move', to: from - 1 }, from > first)
    add(vertical ? '向下移动' : '向右移动', { ...pos, kind: 'move', to: from + 1 }, from >= first && from < last[axis])
    add('删除当前' + names[axis], { ...pos, kind: 'delete' }, from >= first && last[axis] > 0)
    menu.hidden = false
    const r = handle.getBoundingClientRect()
    const x = vertical ? r.left - menu.offsetWidth - 4 : r.left
    const y = vertical ? r.top : r.bottom + 4
    menu.style.left = Math.max(host.left + 4, Math.min(host.right - menu.offsetWidth - 4, x)) + 'px'
    menu.style.top = Math.max(host.top + 4, Math.min(host.bottom - menu.offsetHeight - 4, y)) + 'px'
  }

  function rail(axis: TableAxis) {
    const vertical = axis === 'row'
    const strip = document.createElement('div')
    strip.className = 'table-axis ' + axis
    const guide = document.createElement('div')
    guide.className = 'table-guide'
    const handle = button(names[axis], '', axis)
    const plus = button('+', vertical ? '在下方插入行' : '在右侧插入列', 'add-' + axis)
    const insert = (): AxisEdit => ({ axis, row, col, kind: 'insert', to: (vertical ? row : col) + 1 })
    plus.onclick = () => commit(insert())
    plus.onpointerenter = () => preview(insert())
    plus.onpointerleave = clearPreview
    handle.onclick = () => openMenu(axis, handle)
    handle.onpointerdown = e => {
      if (e.button || !menu.hidden || (vertical && !row)) return
      // 捕获后跨格拖动不会被原有 pointerover 误判成框选。
      if (e.isTrusted) handle.setPointerCapture(e.pointerId)
      drag = { axis, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
    }
    strip.append(handle, plus)
    root.append(guide, strip)
    return { guide, strip, handle }
  }

  const rows = rail('row'), cols = rail('col')
  function paint(target: HTMLTableCellElement) {
    cell = target
    row = (cell.parentElement as HTMLTableRowElement).rowIndex
    col = cell.cellIndex
    const r = cell.getBoundingClientRect()
    root.dataset.row = String(row)
    root.dataset.col = String(col)
    const label = (b: HTMLButtonElement, name: string) => {
      b.title = name + (name === '表头' ? '，点击操作' : '，点击操作或拖动移位')
      b.setAttribute('aria-label', b.title)
    }
    label(rows.handle, row ? '第 ' + (row + 1) + ' 行' : '表头')
    label(cols.handle, '第 ' + (col + 1) + ' 列')
    box(rows.guide, left, Math.max(top, r.top), right - left, Math.min(bottom, r.bottom) - Math.max(top, r.top))
    box(cols.guide, Math.max(left, r.left), top, Math.min(right, r.right) - Math.max(left, r.left), bottom - top)
    box(rows.strip, left - 18, Math.max(top, Math.min(bottom - 40, r.top + (r.height - 40) / 2)), 18, 40)
    const x = Math.max(left, Math.min(right - 44, r.left + (r.width - 44) / 2))
    if (roomBelow) box(cols.strip, x, bounds.bottom, 44, 20)
    else if (seam && seam >= top + 7) box(cols.strip, x, seam - 7, 44, 14)
    else cols.strip.hidden = true
  }

  function move(e: PointerEvent) {
    if (drag) {
      if (e.pointerId !== drag.id) return
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return
      drag.moved = true
      drag.to = undefined
      clearPreview()
      const hit = cellOf(table, document.elementFromPoint(e.clientX, e.clientY))
      if (!hit) return
      const vertical = drag.axis === 'row'
      const r = hit.getBoundingClientRect()
      const i = vertical ? (hit.parentElement as HTMLTableRowElement).rowIndex : hit.cellIndex
      const after = vertical ? e.clientY >= r.top + r.height / 2 : e.clientX >= r.left + r.width / 2
      const edge = i + Number(after)
      const from = vertical ? row : col
      const to = edge > from ? edge - 1 : edge
      if (to === from || (vertical && !to)) return
      drag.to = to
      mark(drag.axis, vertical ? (after ? r.bottom : r.top) : (after ? r.right : r.left))
      return
    }
    if (!menu.hidden || (e.target instanceof Node && root.contains(e.target))) return
    const hit = cellOf(table, e.target)
    if (!hit || e.buttons || !current()) return close()
    if (cell !== hit) paint(hit)
  }
  window.addEventListener('pointermove', move, { capture: true, signal })
  window.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return
    if (drag.moved) move(e)
    const { axis, moved, to } = drag
    drag = undefined
    if (!moved) return
    if (to === undefined) close()
    else commit({ kind: 'move', axis, row, col, to })
  }, { capture: true, signal })
  window.addEventListener('pointercancel', close, { signal })
  window.addEventListener('pointerdown', e => {
    if (!(e.target instanceof Node) || !root.contains(e.target)) close()
  }, { capture: true, signal })
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && pinned()) {
      e.preventDefault()
      e.stopPropagation()
    }
    close()
  }, { capture: true, signal })
  window.addEventListener('blur', close, { signal })
  window.addEventListener('resize', close, { signal })
  scroller.addEventListener('scroll', close, { passive: true, signal })
  paint(initial)
  document.body.append(root)
}
