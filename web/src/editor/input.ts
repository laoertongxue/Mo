import { tid } from '../documents/session'
import { selection, editorState, splitInputBurst } from './session'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { wireSourceInput } from './source-input'
import { wireToolbar } from '../app/toolbar'
import { wireShortcuts } from '../app/shortcuts'
import { content, scroller, spacer } from '../app/dom'
import { readOnly } from './modes'
import { renderStats } from '../app/status'
import { setTaskChecked, jumpToFootnote } from './tasks'
import { detailsProgrammatic, rememberDetailsOpen, writeDetailsOpen } from './details'
import { wireBlockControls } from './block-controls'
import { continueAtEnd, placeInGap } from './document-end'
import { objectMouseDown } from './object-tools'
import { openWikilink } from './media'
import { openUrl } from '@tauri-apps/plugin-opener'
import { drawSpan, clearSpan } from './selection'
import { activateAt, activateBlock } from './activation'
import { selectClickedText } from './formatting'
import { pointToSource } from '../caret'
import { rawToNorm } from '../proxy'
import { drawCaret } from './caret'
import { refreshSelectionTools } from './selection-tools'
import { showLibraryContextMenu } from '../library/notes'
import { isTable, isHtmlTable } from '../markup-edit'
import { cellAt } from '../table-dom'
import { tableState, paintCellRange, clearCellRange } from './tables'
import { wireInlineInput } from './inline-input'
import { wireTableInput, selectedCells } from './table-input'
import { showEditorContextMenu } from './context-menu'

export function wireInput() {
  // 移走再移回原位也意味着重新起笔，不能只依赖两次编辑的偏移是否相邻。
  const splitHistory = () => {
    if (!proxy.ime.isComposing && !editorState.srcComposing) splitInputBurst(tid())
  }
  document.addEventListener('keydown', e => {
    if (!e.isComposing && /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(e.key)) splitHistory()
  }, true)
  document.addEventListener('pointerdown', splitHistory, true)
  wireInlineInput()
  wireTableInput()
  wireSourceInput()
  wireToolbar()
  wireShortcuts()
  // 点击渲染层 → 把点击位置换算成源码偏移 → 激活该块。
  // 键盘 Space 勾选只触发 change、不经过 mousedown：按新的 checked 状态真正写回源码。
  content.addEventListener('change', (e) => {
    const t = e.target
    if (!(t instanceof HTMLInputElement) || t.type !== 'checkbox') return
    if (readOnly) {
      t.checked = !t.checked
      renderStats('只读模式不能修改任务')
      return
    }
    void setTaskChecked(t, t.checked)
  })
  // 原生 <details> 折叠/展开会改变块高（且 toggle 不冒泡，用捕获）：
  // 不 remeasure 的话虚拟器仍按旧高度排下一块，展开正文会被下一块盖住/点不到（真机复现）。
  // 用户/合成 .click() 的切换把 open 写回源码；mount/重渲染的 memo 程序性恢复只登记目标值，不触发 edit。
  content.addEventListener(
    'toggle',
    (e) => {
      const el = e.target as HTMLElement | null
      if (!el || el.tagName !== 'DETAILS') return
      const d = el as HTMLDetailsElement
      const prog = detailsProgrammatic.get(d)
      if (prog !== undefined) {
        detailsProgrammatic.delete(d)
        if (d.open === prog) return // 程序恢复（restoreDetailsOpen 设的 open）→ 不是用户切换，不写源码
      }
      const blk = el.closest('.blk') as HTMLElement | null
      const idx = Number(blk?.dataset.index)
      // 已离屏/被换掉的旧 DOM 排队的 toggle（如刚切标签）不能拿新当前标签去写源码或污染 memo。
      if (blk && blk.isConnected && Number.isFinite(idx)) {
        rememberDetailsOpen(blk, d)
        editorState.v?.remeasure(idx)
        // 只读：只保留运行时 memo 展开（重挂时由 restoreDetailsOpen 兜底），绝不写源码。
        if (!readOnly) writeDetailsOpen(blk, d, idx)
      }
    },
    true,
  )
  wireBlockControls()
  // 虚拟列表的正文容器没有高度，末块下方的点击实际落在滚动区。
  scroller.addEventListener('mousedown', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    if (readOnly || proxy.ime.isComposing || editorState.srcComposing || editorState.viewMode === 'source') return
    const last = editorState.v.metaCount() - 1
    const block = editorState.v.nodeAt(last)
    if (e.target !== scroller && e.target !== spacer && e.target !== content && e.target !== block) return
    if (e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth) return
    if (last >= 0) {
      if (!block) return
      // 段尾 margin 也属于空白。点在文字同一行右边、图片和表格内部仍走原处理。
      let end = block.lastElementChild
      if (end?.classList.contains('blk-grip')) end = end.previousElementSibling
      const boundary = e.target === block && end ? end : block
      if (e.clientY < boundary.getBoundingClientRect().bottom) return
    }
    e.preventDefault()
    void continueAtEnd()
  }, true)
  content.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || proxy.ime.isComposing) return
    const t = e.target as HTMLElement
    if (e.defaultPrevented || t.id === 'img-handle' || t.closest?.('.blk-grip, .fm-toggle') || t.closest?.('.col-resize')) return
    if (objectMouseDown(e, t)) return
    // 任务列表的勾选框：点击 = 勾选/取消勾选（改源码里的 "[ ]" ↔ "[x]"）。
    if (t instanceof HTMLInputElement && t.type === 'checkbox') {
      e.preventDefault()
      if (readOnly) {
        renderStats('只读模式不能修改任务')
        return
      }
      // 鼠标和键盘只从 change 提交一次，以浏览器切换后的状态为准。
      return
    }
    // 脚注引用（M3.1）：点 <sup> 跳到定义块——定义可能在文档另一头。
    const fnref = t.closest?.('sup.footnote-ref') as HTMLElement | null
    if (fnref) {
      e.preventDefault()
      void jumpToFootnote(fnref)
      return
    }
    // 单击打开链接。⌥ 单击才把光标放进文字里编辑。
    const editLink = e.altKey
    const wiki = t.closest?.('a.md-wikilink') as HTMLAnchorElement | null
    if (wiki && !editLink) {
      e.preventDefault()
      void openWikilink(wiki.dataset.wiki || wiki.textContent || '')
      return
    }
    const link = t.closest?.('a[href]') as HTMLAnchorElement | null
    if (link && !editLink) {
      const href = link.getAttribute('href') ?? ''
      if (/^(https?:|mailto:)/i.test(href)) {
        e.preventDefault()
        void openUrl(href)
        return
      }
    }
    const blk = t.closest?.('.blk') as HTMLElement | null
    if (!blk) return
    const index = Number(blk.dataset.index)
    if (!Number.isFinite(index)) return
    e.preventDefault() // 别让浏览器把焦点/原生光标抢走
    if (t === blk && !e.shiftKey && blk.style.paddingTop) {
      const rows = editorState.v.metaAt(index)?.blank_offsets?.length ?? 0
      const height = parseFloat(getComputedStyle(blk).paddingTop)
      const y = e.clientY - blk.getBoundingClientRect().top
      if (rows && y >= 0 && y < height && placeInGap(index, Math.floor(y * rows / height))) return
    }
    const seq = ++selection.dragSeq
    selection.dragging = true
    dragStart = { x: e.clientX, y: e.clientY }
    const table = t.closest<HTMLTableElement>('table[data-table-kind="md"]')
    const hit = !readOnly && table && table.parentElement === blk ? cellAt(table, t) : null
    dragCell = table && hit ? { table, index, r: hit.r, c: hit.c } : null
    selection.dragBlock = -1
    const anchor =
      e.shiftKey && !selectedCells() && editorState.activeBlock >= 0
        ? {
            index: selection.spanSel?.aBlock ?? editorState.activeBlock,
            raw: selection.spanSel?.aRaw ?? editorState.caretRaw,
          }
        : null
    dragReady = (async () => {
      await activateAt(index, e.clientX, e.clientY)
      if (seq !== selection.dragSeq || editorState.activeBlock !== index) return
      selection.dragBlock = anchor?.index ?? index
      selection.dragRaw = anchor?.raw ?? editorState.caretRaw
      if (anchor && (index !== selection.dragBlock || editorState.caretRaw !== selection.dragRaw)) {
        selection.spanSel = {
          aBlock: selection.dragBlock,
          aRaw: selection.dragRaw,
          fBlock: index,
          fRaw: editorState.caretRaw,
        }
        void drawSpan()
      } else if (e.detail >= 2) {
        selectClickedText(e.detail)
      }
    })()
  })

  // 短拖选可能在块源码回读前就松开，保留最终落点并忽略过时的 mousemove。
  let dragReady = Promise.resolve()
  let dragStart = { x: 0, y: 0 }
  let moveSeq = 0
  let dragCell: { table: HTMLTableElement; index: number; r: number; c: number } | null = null
  // WKWebView 会合并移动事件，有时跨格拖到松手也不派发 pointerover。
  // 从按下和当前坐标直接确定矩形，不能把单元格分隔符变成可覆盖的文字。
  function extendCells(x: number, y: number) {
    if (!dragCell || readOnly || !dragCell.table.isConnected) return false
    const { table, index, r, c } = dragCell
    const node = document.elementsFromPoint(x, y).find(n => n.matches('td,th') && n.closest('table') === table)
    const end = node && cellAt(table, node)
    if (!end || (end.r === r && end.c === c)) return false
    moveSeq++
    clearSpan()
    tableState.cellRange = { table, index, r0: r, c0: c, r1: end.r, c1: end.c }
    paintCellRange(table)
    return true
  }
  async function extendDrag(x: number, y: number) {
    const seq = selection.dragSeq
    const move = ++moveSeq
    await dragReady
    if (
      seq !== selection.dragSeq ||
      move !== moveSeq ||
      selection.dragBlock < 0 ||
      editorState.viewMode === 'source' ||
      editorState.wholeDoc
    )
      return
    const hit = document.elementsFromPoint(x, y).find((el) => el.matches('#content > .blk'))
    if (!(hit instanceof HTMLElement)) return
    const index = Number(hit.dataset.index)
    if (!Number.isInteger(index)) return
    // 跨格拖动形成矩形。此时绝不能再把两点之间的管道和分隔行也选成普通文字。
    if (index === selection.dragBlock && selectedCells()) {
      clearSpan()
      return
    }
    if (index !== selection.dragBlock && tableState.cellRange) clearCellRange()
    const src = await sourceOf(index)
    if (seq !== selection.dragSeq || move !== moveSeq || src == null || editorState.v.nodeAt(index) !== hit) return
    const raw = pointToSource(hit, src, x, y)
    if (raw === null) return
    if (index === selection.dragBlock && raw === selection.dragRaw) clearSpan()
    else selection.spanSel = { aBlock: selection.dragBlock, aRaw: selection.dragRaw, fBlock: index, fRaw: raw }
    if (index !== editorState.activeBlock) await activateBlock(index, src, raw, true, true)
    else {
      editorState.caretRaw = raw
      const n = rawToNorm(src, raw)
      proxy.ta.setSelectionRange(n, n)
      drawCaret()
    }
  }
  document.addEventListener('mousemove', (e) => {
    if (selection.dragging && e.buttons === 1 && !extendCells(e.clientX, e.clientY))
      void extendDrag(e.clientX, e.clientY)
  })
  document.addEventListener('mouseup', (e) => {
    if (!selection.dragging || e.button !== 0) return
    selection.dragging = false
    if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) >= 3) {
      if (!extendCells(e.clientX, e.clientY)) void extendDrag(e.clientX, e.clientY)
    } else refreshSelectionTools()
    dragCell = null
  })
  window.addEventListener('blur', () => {
    dragCell = null
    selection.dragging = false
    selection.dragSeq++
  })
  // 右键：正文 → 段落命令；侧栏笔记卡 → 中文快捷菜单。
  // 其余壳层拦截 WebView 英文「Reload / Inspect Element」。
  // Shift+右键在输入框内放行原生复制粘贴菜单。
  //
  // 监听挂在 document 的**捕获**阶段：实测 WebView2 派发的 contextmenu
  // 不冒泡（`bubbles === false`）→ 挂在 #content 的冒泡阶段收不到事件。
  document.addEventListener(
    'contextmenu',
    (e) => {
      const t = e.target as HTMLElement
      if (e.shiftKey && t.closest?.('input, textarea, [contenteditable="true"]')) return
      const noteCard = t.closest?.('.lib-card') as HTMLElement | null
      if (noteCard?.dataset.path) {
        e.preventDefault()
        showLibraryContextMenu(e.clientX, e.clientY, noteCard.dataset.path)
        return
      }
      if (t.closest?.('#content')) {
        e.preventDefault()
        const blk = t.closest?.('.blk') as HTMLElement | null
        const index = blk ? Number(blk.dataset.index) : NaN
        void (async () => {
          if (Number.isFinite(index)) await activateAt(index, e.clientX, e.clientY)
          // 右键保留已框选的单元格（合并要用）：点在选区内保留；点在未选区/表外重置或清空。
          const cell = t.closest?.('td,th') as HTMLTableCellElement | null
          const table = cell?.closest('table') as HTMLTableElement | null
          // 只对可编辑表维护框选：容器表/多表/嵌套表均按实际命中的表；只读不画高亮/不留陈旧 cellRange。
          const tableEditable =
            !!table && !readOnly && (isTable(editorState.activeRaw) || isHtmlTable(editorState.activeRaw))
          if (table && Number.isFinite(index) && tableEditable) {
            const hit = cellAt(table, cell!)
            if (hit) {
              if (e.shiftKey && tableState.cellRange?.table === table) {
                tableState.cellRange = { ...tableState.cellRange, r1: hit.r, c1: hit.c }
                paintCellRange(table)
              } else {
                const inRange =
                  !!tableState.cellRange &&
                  tableState.cellRange.table === table &&
                  hit.r >= Math.min(tableState.cellRange.r0, tableState.cellRange.r1) &&
                  hit.r <= Math.max(tableState.cellRange.r0, tableState.cellRange.r1) &&
                  hit.c >= Math.min(tableState.cellRange.c0, tableState.cellRange.c1) &&
                  hit.c <= Math.max(tableState.cellRange.c0, tableState.cellRange.c1)
                if (!inRange) {
                  tableState.cellRange = { index, table, r0: hit.r, c0: hit.c, r1: hit.r, c1: hit.c }
                  paintCellRange(table)
                }
              }
            }
          } else if (tableState.cellRange) {
            clearCellRange()
          }
          showEditorContextMenu(e.clientX, e.clientY, t)
        })()
        return
      }
      if (t.closest?.('#app, #sidebar, #library, #topbar, #statusbar, #more-menu')) {
        e.preventDefault()
      }
    },
    true,
  )
}
