import { selection, editorState } from './session'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { wireSourceInput } from './source-input'
import { wireToolbar } from '../app/toolbar'
import { wireShortcuts } from '../app/shortcuts'
import { content } from '../app/dom'
import { readOnly } from './modes'
import { renderStats } from '../app/status'
import { setTaskChecked, toggleTask, jumpToFootnote } from './tasks'
import { detailsProgrammatic, rememberDetailsOpen, writeDetailsOpen } from './details'
import { moveBlock } from './blocks'
import { editDiagram } from './writing-actions'
import { selectImage } from './images'
import { openWikilink } from './media'
import { openUrl } from '@tauri-apps/plugin-opener'
import { beginEmptyEdit } from './typing'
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
import { showEditorContextMenu } from './context-menu'

export function wireInput() {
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
  content.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types
    if (types && [...types].includes('application/x-mo-block')) e.preventDefault()
  })
  content.addEventListener('drop', (e) => {
    const raw = e.dataTransfer?.getData('application/x-mo-block') || ''
    if (!raw) return
    e.preventDefault()
    const from = Number(raw)
    const blk = (e.target as HTMLElement).closest?.('.blk') as HTMLElement | null
    const to = Number(blk?.dataset.index)
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return
    void moveBlock(from, to)
  })
  content.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || proxy.ime.isComposing) return
    const t = e.target as HTMLElement
    if (t.id === 'img-handle' || t.closest?.('.fm-toggle') || t.closest?.('.col-resize')) return
    const graph = t.closest?.('.md-mermaid, .md-mermaid-error, .md-mermaid-pending')
    if (graph && e.button === 0 && !readOnly) {
      e.preventDefault()
      const index = Number(graph.closest<HTMLElement>('.blk')?.dataset.index)
      if (Number.isInteger(index)) void editDiagram(index)
      return
    }
    const img = t.closest?.('img') as HTMLImageElement | null
    if (img) selectImage(img)
    // 任务列表的勾选框：点击 = 勾选/取消勾选（改源码里的 "[ ]" ↔ "[x]"）。
    if (t instanceof HTMLInputElement && t.type === 'checkbox') {
      e.preventDefault()
      if (readOnly) {
        renderStats('只读模式不能修改任务')
        return
      }
      void toggleTask(t)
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
    if (!blk) {
      if (editorState.v.metaCount() === 0) {
        e.preventDefault()
        beginEmptyEdit()
      }
      return
    }
    const index = Number(blk.dataset.index)
    if (!Number.isFinite(index)) return
    e.preventDefault() // 别让浏览器把焦点/原生光标抢走
    const seq = ++selection.dragSeq
    selection.dragging = true
    dragStart = { x: e.clientX, y: e.clientY }
    selection.dragBlock = -1
    const anchor =
      e.shiftKey && editorState.activeBlock >= 0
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
    if (selection.dragging && e.buttons === 1) void extendDrag(e.clientX, e.clientY)
  })
  document.addEventListener('mouseup', (e) => {
    if (!selection.dragging || e.button !== 0) return
    selection.dragging = false
    if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) >= 3) void extendDrag(e.clientX, e.clientY)
    else refreshSelectionTools()
  })
  window.addEventListener('blur', () => {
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
