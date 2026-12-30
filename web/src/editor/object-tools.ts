import { readBlockWindow, absoluteChange } from './block-window'
import { invoke } from '@tauri-apps/api/core'
import { content, scroller } from '../app/dom'
import { renderStats, reportFailure } from '../app/status'
import type { EditOut } from '../app/types'
import { srcRange } from '../caret'
import { cur } from '../documents/session'
import { KIND } from '../virtual'
import { imageKey } from './image-tools'
import { clearImageSelection, imageLayouts, positionImageHandle, selectImage } from './images'
import { imageControls } from './image-controls'
import { imageLayoutChange, type ImageAction } from './image-layout'
import { proxy } from './instance'
import { readOnly } from './modes'
import { objectChange, type ObjectAction, type ObjectTarget } from './object-edit'
import { applyEdit } from './patch'
import { clearSpan } from './selection'
import { editorState, enqueueTabEdit, selection } from './session'
import { syncSourceView } from './source'
import { clearCellRange } from './tables'
import { copyRendered } from './clipboard'
import { selectedCells, clearCopiedCells } from './table-input'
import { doUndo, doRedo } from './history'
import { editDiagram } from './writing-actions'

const graphSelector = '.md-mermaid, .md-mermaid-error, .md-mermaid-pending'
const labels = { image: '图片', diagram: '图表', table: '表格' }
const commands = { before: '上方插入段落', after: '下方插入段落', duplicate: '复制一份', delete: '删除', edit: '编辑源码' }

function position(bar: HTMLElement, object: HTMLElement) {
  const host = scroller.getBoundingClientRect()
  const r = object.getBoundingClientRect()
  bar.hidden = r.bottom < host.top || r.top > host.bottom
  if (bar.hidden) return
  bar.style.maxWidth = Math.max(0, host.width - 16) + 'px'
  const x = r.left + (r.width - bar.offsetWidth) / 2
  const above = r.top - bar.offsetHeight - 8
  const below = r.bottom + 8
  const y = above >= host.top ? above : Math.min(below, host.bottom - bar.offsetHeight - 8)
  bar.style.left = Math.max(host.left + 8, Math.min(host.right - bar.offsetWidth - 8, x)) + 'px'
  bar.style.top = Math.max(host.top + 4, y) + 'px'
}

function imageTarget(image: HTMLImageElement, block: HTMLElement): ObjectTarget {
  const path = (el: HTMLImageElement) => el.dataset.rel || el.getAttribute('src') || ''
  const url = path(image)
  const range = srcRange(image)
  if (range) return { kind: 'image', url, range, occurrence: 0 }
  // 引用图由渲染器解析，源码中的 HTML 图序号不能把这些同路径图片也算进去。
  const key = imageKey(url)
  const matches = [...block.querySelectorAll<HTMLImageElement>('img:not([data-src])')]
    .filter(el => imageKey(path(el)) === key)
  return { kind: 'image', url, range, occurrence: matches.indexOf(image), htmlCount: matches.length }
}

/** 单元格仍交给原有点击、框选和 Tab。图片和图表的选中态不激活正文输入代理。 */
export function objectMouseDown(e: MouseEvent | null, t: HTMLElement): boolean {
  const graph = t.closest<HTMLElement>(graphSelector)
  const image = graph ? null : t.closest('img')
  const object = graph ?? image ?? t.closest('table')
  if (!object || t.closest('button, input') || (!graph && t.closest('a'))) return false
  if (readOnly || editorState.srcComposing || editorState.viewMode === 'source') {
    if (image) e?.preventDefault()
    return !!(graph || image)
  }
  if (e && (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey)) return false
  const block = object.closest<HTMLElement>('.blk')
  const index = Number(block?.dataset.index)
  if (!block || !Number.isInteger(index) || editorState.v.nodeAt(index) !== block) return false
  const meta = editorState.v.metaAt(index)
  const owner = cur()
  if (!meta || !owner) return false
  const target: ObjectTarget = graph ? { kind: 'diagram' } : image
    ? imageTarget(image, block)
    : { kind: 'table', html: meta.kind === KIND.HTML }
  const cell = target.kind === 'table'
  const layout = image && (meta.kind === KIND.PARAGRAPH || meta.kind === KIND.HTML) ? imageLayouts.get(image) : null
  // 引用、列表中的表格和图表只是块的一部分，不能对外层整块执行复制或删除。
  if (cell && (object.parentElement !== block || (meta.kind !== KIND.TABLE && meta.kind !== KIND.HTML))) return false
  if (!cell) {
    e?.preventDefault()
    selection.dragSeq++
    selection.dragging = false
    clearSpan()
    clearCellRange()
    content.querySelectorAll('td.md-cell, th.md-cell').forEach(cell => cell.classList.remove('md-cell'))
  }

  const bar = document.createElement('div')
  bar.className = 'object-tools'
  bar.dataset.object = target.kind
  bar.tabIndex = -1
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', labels[target.kind] + '操作')
  const controller = new AbortController()
  const { signal } = controller
  const { rev, path } = owner
  const { historyVisit, viewMode } = editorState
  const current = () => !signal.aborted && !readOnly && !proxy.ime.isComposing && !editorState.srcComposing &&
    cur() === owner && owner.path === path && owner.rev === rev && editorState.historyVisit === historyVisit &&
    editorState.viewMode === viewMode && object.isConnected && editorState.v.nodeAt(index) === block &&
    Number(block.dataset.index) === index && block.contains(object)
  const close = () => {
    if (signal.aborted) return
    controller.abort()
    if (layout && editorState.v.nodeAt(index) === block) editorState.v.remeasure(index)
    resize.disconnect()
    observer.disconnect()
    object.classList.remove('object-selected')
    if (image) clearImageSelection()
    bar.remove()
  }
  const refresh = () => {
    if (!current()) return close()
    if (image) positionImageHandle(image)
    position(bar, object)
  }
  const resize = new ResizeObserver(() => {
    if (layout && current()) editorState.v.remeasure(index)
    refresh()
  })
  const observer = new MutationObserver(() => { if (!current()) close() })
  observer.observe(content, { childList: true })
  observer.observe(block, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-index'] })
  observer.observe(proxy.ta, { attributes: true, attributeFilter: ['readonly'] })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-view'] })
  resize.observe(scroller)
  resize.observe(object)
  scroller.addEventListener('scroll', refresh, { passive: true, signal })
  window.addEventListener('resize', refresh, { signal })
  document.addEventListener('mousedown', event => {
    const el = event.target as Element
    if (!bar.contains(el) && el.id !== 'img-handle' && !(object.contains(el) && el.closest('.diagram-zoom'))) close()
  }, { capture: true, signal })
  document.addEventListener('focusin', event => {
    if (!bar.contains(event.target as Node) && !(cell && event.target === proxy.ta)) close()
  }, { signal })
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (image && event.target === bar && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      event.stopPropagation()
      close()
      proxy.ta.focus({ preventScroll: true })
      void (event.shiftKey ? doRedo() : doUndo())
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      proxy.ta.focus({ preventScroll: true })
    } else if (cell && event.target === proxy.ta) close()
  }, { capture: true, signal })
  bar.onmousedown = event => {
    if (!(event.target as HTMLElement).closest('.image-grip')) event.preventDefault()
  }

  const run = (action: ObjectAction | 'edit' | ImageAction) => {
    if (!current() || bar.hasAttribute('aria-busy')) return
    if (action === 'edit') {
      close()
      void editDiagram(index).catch(error => reportFailure(String(error)))
      return
    }
    bar.setAttribute('aria-busy', 'true')
    const tab = owner.id
    editorState.lastEdit = enqueueTabEdit(tab, async () => {
      if (!current()) return
      const slot = typeof action === 'object' && 'slot' in action
        ? action.slot === 'end' ? owner.blocks.length :
          owner.blocks.findIndex((_, i) => editorState.v.metaAt(i)?.u16_start === action.slot)
        : undefined
      if (slot !== undefined && slot < 0) return
      const {text:raw, origin, starts, first} = await readBlockWindow(tab, i => editorState.v.metaAt(i),
        index, Math.min(owner.blocks.length-1, slot ?? index), true)
      if (!current()) return
      const next = starts[index-first+1]
      const start = meta.u16_start - origin
      const local = typeof action === 'string'
        ? objectChange(raw, start, next, target, action)
        : layout && imageLayoutChange(raw, start, next, layout,
          'slot' in action && action.slot !== 'end' ? {slot:action.slot-origin} : action)
      if (!local) {
        renderStats(typeof action === 'object' ? '图片边界或换行格式不明确，请在源码中操作' : '无法确定独立对象的边界，请在源码中操作')
        return
      }
      if (local.text === raw.slice(local.start, local.end)) return
      const plan = absoluteChange(local, origin)
      const imageIndex = slot === undefined ? index : slot > index ? slot - 1 : slot
      const out = await invoke<EditOut>('edit', { tab, ...plan, merge: false })
      // 向上重排时改写区间的末端仍在旧段。落点和接下来恢复的工具条都应跟随图片。
      if (layout && typeof action === 'object' && 'slot' in action && out.block_count === owner.blocks.length) {
        const moved = out.meta[imageIndex - out.win_from]
        if (moved && moved.kind === meta.kind) {
          out.caret_block = imageIndex
          out.caret_block_u16 = moved.u16_start
          out.caret_source = layout.source
          out.caret_u16 = layout.source.length
        }
      }
      // 上插时编辑终点在原块开头。让代理选中新段占位，第一笔直接替换它。
      if ('placeholder' in plan && plan.placeholder) {
        const at = plan.start + plan.text.indexOf('\u200b')
        const i = out.meta.findIndex(m => m.u16_start === at && m.kind === KIND.PARAGRAPH)
        if (i >= 0) {
          out.caret_block = out.win_from + i
          out.caret_block_u16 = at
          out.caret_source = '\u200b'
          out.caret_u16 = 1
        }
      }
      const restoreTools = current()
      if (restoreTools) {
        close()
        clearSpan()
        clearCellRange()
        proxy.ta.focus({ preventScroll: true })
      }
      applyEdit(out, false, tab)
      if (restoreTools && image && typeof action === 'object' && out.caret_block === imageIndex) {
        const seq = selection.dragSeq
        const changed = owner.rev
        // 编辑返回后，图片需要等虚拟块、资源和宽度标注完成再恢复工具条。
        let retries = 15
        const restore = () => {
          if (owner !== cur() || owner.rev !== changed || editorState.historyVisit !== historyVisit ||
              editorState.viewMode !== viewMode || seq !== selection.dragSeq ||
              (document.activeElement !== proxy.ta && document.activeElement !== document.body) ||
              proxy.ime.isComposing || readOnly) return
          const img = editorState.v.nodeAt(imageIndex)?.querySelector<HTMLImageElement>('img[data-image-align]')
          if (img && imageLayouts.has(img)) objectMouseDown(null, img)
          else if (--retries) requestAnimationFrame(restore)
        }
        void editorState.v.whenSettled().then(() => requestAnimationFrame(restore))
      }
      await syncSourceView(tab)
    }).catch(error => reportFailure('对象操作失败 · ' + String(error)))
      .finally(() => bar.removeAttribute('aria-busy'))
  }

  function button(action: ObjectAction | 'edit') {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.objectAction = action
    b.textContent = commands[action]
    b.onclick = () => run(action)
    bar.append(b)
  }
  if (image) {
    const resizeImage = layout ? imageControls(bar, index, { down: e ?? undefined, image, layout, signal, current, run }) : null
    selectImage(image, resizeImage)
    if (!layout) {
      const hint = document.createElement('span')
      hint.className = 'image-layout-hint'
      hint.textContent = '图片单独成段后可拖动和排版'
      bar.append(hint)
    }
  }
  if (graph) button('edit')
  if (!graph || meta.kind === KIND.CODE) {
    button('before')
    button('after')
    button('duplicate')
    button('delete')
  }
  if (cell) {
    const normal = [...bar.children]
    const options = document.createElement('div')
    options.hidden = true
    const count = document.createElement('span')
    const copy = document.createElement('button')
    const clear = document.createElement('button')
    copy.type = clear.type = 'button'
    copy.textContent = '复制选区'
    clear.textContent = '清空内容'
    copy.onclick = () => { if (current() && selectedCells()?.table === object) void copyRendered() }
    clear.onclick = () => {
      const cells = selectedCells()
      if (current() && cells?.table === object) clearCopiedCells(cells)
    }
    options.append(count, copy, clear)
    bar.append(options)
    const update = () => {
      const range = selectedCells()
      const multiple = !!range && range.table === object
      if (multiple) count.textContent = '已选 ' + (Math.abs(range.r0 - range.r1) + 1) *
        (Math.abs(range.c0 - range.c1) + 1) + ' 格'
      for (const button of normal) (button as HTMLElement).hidden = multiple
      options.hidden = !multiple
    }
    object.addEventListener('pointerover', update, { signal })
    document.addEventListener('mouseup', update, { signal })
    update()
  }
  object.classList.add('object-selected')
  document.body.append(bar)
  refresh()
  if (!cell) bar.focus({ preventScroll: true })
  return !cell
}
