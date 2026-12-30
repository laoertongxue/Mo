import { renderTabBar, updateTitle, beginEmptyEdit, drawSpan } from './actions'
import { selection, mergeOpenTabs, editorState } from './session'
import { proxy } from './instance'
import type { EditOut } from '../app/types'
import { docState, tabs } from '../documents/session'
import { clipU16, noteU16Splice, foldU16 } from '../virtual'
import { normalizeSource, rawToNorm } from '../proxy'
import { scheduleIdle } from '../documents/drafts'
import { clearInlineReveal } from './caret'
import { overlayState, scheduleDrawCaret } from './overlay'
import { statusState, scheduleDocInfo, updateDirtyUI } from '../app/status'
import { selectedImg, clearImageSelection } from './images'
import { applyFocusMark, typewriterMode } from './modes'
import { clampCaretOffset } from '../caret-entry'
import { clearImeOverlay, setPendingFromCommit } from './composition'
import { caretEl, scroller, srcMode } from '../app/dom'
import { scheduleMathBar } from './math'

/** 把 Rust 的编辑结果落到发起编辑的那个标签上。已经切走了就不改当前视图。 */
/**
 * 把一笔编辑的结果落到视图上。
 *
 * `expectInput` 是这笔编辑入队时代理框里的内容：用户可能在这笔跑完之前又敲了字，
 * 那时无条件回写会把新敲的字抹掉（快打时丢字）。传了它就只在代理框还是原样时才回写。
 */
export function applyEdit(out: EditOut, keepCaret = false, origin = docState.curId, expectInput?: string) {
  // 任何非 commitInput/commitSource 的编辑（Enter/命令/撤销/重做/粘贴块…）merge=false，Rust 侧 merge_tail 已清；
  // commit 路径在 applyEdit 之后按实际 merge 重新登记。避免切回标签时误判“还有链”而孤立首字。
  mergeOpenTabs.delete(origin)
  const t = tabs.find((x) => x.id === origin)
  const wasDirty = t?.dirty
  if (t) {
    if (!out.full && out.line_delta) {
      for (let i = out.win_from + out.win_old_len; i < t.blocks.length; i++) {
        t.blocks[i].start_line += out.line_delta
      }
    }
    t.dirty = true
    // 勾选任务不改变文本长度或段界，保留当前文末落点。
    if (!keepCaret || out.u16_delta !== 0) t.paragraphEnd = undefined
    t.rev++
    if (!keepCaret) { t.whole = false; t.wholeExtent = undefined }
  }
  if (!keepCaret && origin === docState.curId) editorState.wholeDoc = false
  if (origin !== docState.curId) {
    if (t) {
      if (out.full) {
        // 整篇重建：后台标签的块表整体换掉。
        t.blocks = out.meta
        t.u16 = { from: 0, bias: 0 }
      } else {
        clipU16(t.blocks, t.u16, out.win_from + out.win_old_len)
        t.blocks.splice(out.win_from, out.win_old_len, ...out.meta)
        noteU16Splice(t.u16, out.win_new_len - out.win_old_len)
        foldU16(t.blocks, t.u16, out.win_from + out.win_new_len, out.u16_delta)
      }
      if (!keepCaret) {
        if (out.block_count === 0) {
          t.activeBlock = -1
          t.activeRaw = ''
          t.activeNorm = ''
          t.caretRaw = 0
          t.whole = true
          t.fullRaw = ''
        } else {
          t.activeBlock = out.caret_block
          t.activeRaw = out.caret_source
          t.activeNorm = normalizeSource(out.caret_source)
          t.caretRaw = out.caret_u16
        }
      }
    }
    if (!wasDirty) renderTabBar()
    scheduleIdle()
    return
  }
  // 组字期禁止重挂活动块 DOM（候选窗会抖）；元数据仍更新，HTML 延后。
  // 同窗块数不变时 spliceBlocks 会 keepDom，组字期也不会把活动窗摘掉。
  const deferDom = proxy.ime.isComposing && !keepCaret
  // patch 会改 innerHTML；先丢掉行内展开，避免持有游离 DOM。
  if (!deferDom) clearInlineReveal()
  if (out.full) {
    // 整篇重建：块表整体替换，HTML 由虚拟滚动器按视口重新取
    // （Rust 端不再为 4 万块逐块渲染——那要 5 秒）。
    // 标签页的 blocks 必须指向新数组：否则切走再切回会用旧块表（块数/起点全部错位），
    // 下一键按旧 meta 的 u16_start 写进错误位置（真机长文两标签复现）。
    if (t) {
      t.blocks = out.meta
      t.u16 = { from: 0, bias: 0 }
    }
    if (deferDom) overlayState.deferredPatch = out
    else editorState.v.setBlocks(out.meta, true)
  } else {
    // 块表与索引平移（编辑可能拆块/并块）。块数不变 → 保留 DOM。
    editorState.v.spliceBlocks(out.win_from, out.win_old_len, out.meta)
    // 窗口之外的块：全局 UTF-16 起点平移（内容没变，但位置动了）。
    editorState.v.shiftU16(out.win_from + out.win_new_len, out.u16_delta)
    if (deferDom) {
      overlayState.deferredPatch = out
    } else {
      // 窗口内的块一起重渲染；同 html 跳过对 keepDom 邻居生效。
      editorState.v.patchBlocks(out.win_from, out.html)
      // 定义变了（改了 URL、加了脚注引用…）→ 引用它的块要重新渲染，
      // 否则链接还指着旧 URL、脚注编号还是旧的。
      if (out.defs_changed) void editorState.v.refreshMounted()
    }
  }
  const changedState = !wasDirty || !docState.dirty
  docState.dirty = true
  if (changedState || out.win_old_len !== out.win_new_len || out.full) updateTitle()
  if (changedState) {
    renderTabBar()
  }
  statusState.docCharsCache = -1
  if (keepCaret) scheduleDocInfo()
  // 编辑/重挂后图片可能已不是同一个节点：悬空选中/手柄必须清掉，防止拖到错误块。
  queueMicrotask(() => {
    if (selectedImg && !selectedImg.isConnected) clearImageSelection()
  })
  if (keepCaret) {
    // 保留的是源码位置。上方块重测后，屏幕坐标仍要重新计算。
    const rev = t?.rev
    void editorState.v.whenSettled().then(() => {
      if (origin === docState.curId && t?.rev === rev && editorState.viewMode !== 'source' &&
          !proxy.ime.isComposing) scheduleDrawCaret()
    })
    scheduleIdle()
    return
  }
  // 删空全文 / 撤销回 0 块：回到整篇编辑态（与 beginEmptyEdit 一致），否则下一键在 commitInput 里找不到块被静默丢弃。
  if (out.block_count === 0) {
    clearInlineReveal()
    beginEmptyEdit()
    if (t) {
      t.dirty = true
      t.whole = true
    }
    applyFocusMark()
    scheduleDrawCaret()
    updateDirtyUI()
    scheduleDocInfo()
    scheduleIdle()
    return
  }
  // 仅回放当前正文的真实选区。原生输入法持有预编辑时不能重选旧文本。
  if (out.restored_selection && !deferDom && editorState.viewMode !== 'source' && document.activeElement !== srcMode) {
    const { aBlock, aRaw, fBlock, fRaw } = out.restored_selection
    selection.spanSel = { aBlock, aRaw, fBlock, fRaw }
  }
  editorState.activeBlock = out.caret_block
  editorState.activeRaw = out.caret_source
  editorState.activeNorm = normalizeSource(editorState.activeRaw)
  // 空代码模板/HTML 块/表尾注释：Rust 给的 caret 可能在闭围栏/标签/注释之后，夹回可见内容内；
  // 否则回车后直接打字会把 ``` 追加成 ```x（代码块失闭围栏、整块渲染坏）。
  editorState.caretRaw = clampCaretOffset(
    editorState.activeRaw,
    editorState.v.metaAt(editorState.activeBlock)?.kind ?? 0,
    out.caret_u16,
  )
  if (t) {
    t.activeBlock = editorState.activeBlock
    t.activeRaw = editorState.activeRaw
    t.activeNorm = editorState.activeNorm
    t.caretRaw = editorState.caretRaw
  }
  // 用户在这笔跑完之前又敲了字 → 代理框里是更新的内容。
  // 这时既不能拿旧文本盖回去（抹掉新敲的字），也不能动选区
  // （拨回旧位置 → 下一次按键插到新字前面 → 顺序错乱）。
  // 下一笔队列里的编辑会自己把这块拉齐。
  if (!proxy.ime.isComposing && (expectInput === undefined || proxy.ta.value === expectInput)) {
    proxy.ime.writeBack(editorState.activeNorm)
    // 文末 Enter 用 ZWSP 占住的空段：选中它，下一键直接替换，不留幽灵字符。
    if (editorState.activeNorm === '\u200b') {
      proxy.ta.setSelectionRange(0, 1)
    } else {
      const at = rawToNorm(editorState.activeRaw, editorState.caretRaw)
      if (proxy.ta.selectionStart !== at || proxy.ta.selectionEnd !== at) proxy.ta.setSelectionRange(at, at)
    }
  }
  if (!deferDom) {
    overlayState.paintBaseRaw = editorState.activeRaw
    if (expectInput === undefined || proxy.ta.value === expectInput) {
      clearImeOverlay(false)
    } else {
      setPendingFromCommit(proxy.ta.value)
    }
  }
  applyFocusMark()
  const navigation = editorState.v.navigationVersion
  const index = editorState.activeBlock
  const rev = t?.rev
  const click = selection.dragSeq
  const current = () => origin === docState.curId && t?.rev === rev && editorState.activeBlock === index &&
    navigation === editorState.v.navigationVersion && selection.dragSeq === click &&
    editorState.viewMode !== 'source' && !proxy.ime.isComposing && !editorState.wholeDoc
  const paint = () => {
    if (document.activeElement !== proxy.ta || typewriterMode || selection.dragging) return scheduleDrawCaret()
    // 先绘制插入点，再按最新位置滚动；同帧中的中间落点无需逐个排队。
    scheduleDrawCaret(() => {
      if (!current() || document.activeElement !== proxy.ta || selection.spanSel ||
          selection.dragging || typewriterMode || !editorState.v.nodeAt(index)) return
      const caret = caretEl.getBoundingClientRect()
      if (caret.height < 1) return
      const box = scroller.getBoundingClientRect()
      const room = Math.min(box.height * 0.2, Math.max(52, caret.height * 3.5))
      if (caret.bottom > box.bottom - 18) scroller.scrollTop += caret.bottom - box.bottom + room
      else if (caret.top < box.top + 8) scroller.scrollTop -= box.top + room - caret.top
    })
  }
  if (
    !deferDom &&
    !keepCaret &&
    editorState.activeBlock >= 0 &&
    editorState.activeBlock < editorState.v.metaCount() &&
    !editorState.v.nodeAt(editorState.activeBlock)
  ) {
    const idx = editorState.activeBlock
    // setBlocks 刚执行时所有块都暂时缺席。先等这一屏挂载，再区分本屏拆段和异地撤销。
    void editorState.v.whenSettled().then(() => {
      if (!current()) return
      if (editorState.v.nodeAt(idx)) {
        applyFocusMark()
        paint()
        return
      }
      requestAnimationFrame(() => {
        if (!current()) return
        if (editorState.v.nodeAt(idx)) return paint()
        // 仅在真正跨屏时跳转，例如撤销全文删除。用户切页、拖选或滚动会使旧任务失效。
        void editorState.v.scrollToBlock(idx).then(() => {
          if (origin === docState.curId && t?.rev === rev && editorState.activeBlock === idx) {
            applyFocusMark()
            scheduleDrawCaret()
          }
        })
      })
    })
  } else if (!deferDom) {
    paint()
    if (out.win_new_len !== out.win_old_len) {
      void editorState.v.whenSettled().then(() => {
        if (current()) scheduleDrawCaret()
      })
    }
  }
  // 选区恢复不依赖下一次光标闪烁或绘制帧。等虚拟块挂好后立刻量取，
  // 切页、继续输入或重新选择时放弃这次重画。
  const restored = selection.spanSel
  if (out.restored_selection && restored && !deferDom) {
    void editorState.v.whenSettled().then(() => {
      if (origin === docState.curId && selection.spanSel === restored && editorState.viewMode !== 'source')
        void drawSpan()
    })
  }
  if (deferDom) scheduleDrawCaret()
  updateDirtyUI()
  scheduleDocInfo()
  scheduleIdle()
  scheduleMathBar()
}
