import { renderTabBar, updateTitle, beginEmptyEdit } from './actions'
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
import { caretEl, scroller } from '../app/dom'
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
    t.dirty = true
    t.rev++
    if (!keepCaret) t.whole = false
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
    else editorState.v.setBlocks(out.meta)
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
  if (changedState) {
    updateTitle()
    renderTabBar()
  }
  statusState.docCharsCache = -1
  if (keepCaret) scheduleDocInfo()
  // 编辑/重挂后图片可能已不是同一个节点：悬空选中/手柄必须清掉，防止拖到错误块。
  queueMicrotask(() => {
    if (selectedImg && !selectedImg.isConnected) clearImageSelection()
  })
  if (keepCaret) {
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
  // 撤销/整篇重建（典型：全选删除后撤销恢复长文）时 caret 可能落在文末/文首而 scroll 还在别处：
  // activeBlock 未挂载 → 光标不可见、打字改到屏幕外。任何编辑只要 caret 块未挂载，都滚进视口并重刷焦点。
  // （不能只看 out.full：真机 undo 时 out.full 未必为 true，仍会恢复 321 块而 activeBlock 不在窗口。）
  if (
    !deferDom &&
    !keepCaret &&
    editorState.activeBlock >= 0 &&
    editorState.activeBlock < editorState.v.metaCount() &&
    !editorState.v.nodeAt(editorState.activeBlock)
  ) {
    const idx = editorState.activeBlock
    const originTab = origin
    // 换文档后 spacer 新高度在同一任务里还没被 WebKit 布局：立刻 set scrollTop 会按旧 scrollHeight
    // clamp（撤销恢复长文时实测被夹回 0）。等一帧布局后再滚。
    requestAnimationFrame(() => {
      if (
        originTab !== docState.curId ||
        editorState.activeBlock !== idx ||
        !editorState.v ||
        navigation !== editorState.v.navigationVersion ||
        editorState.v.nodeAt(idx)
      )
        return
      void editorState.v.scrollToBlock(idx).then(() => {
        if (originTab === docState.curId && editorState.activeBlock === idx) {
          applyFocusMark()
          scheduleDrawCaret()
        }
      })
    })
  }
  // 只在真实编辑后跟随插入点，浏览前文或滚动时不把用户硬拉回来。
  if (!deferDom && document.activeElement === proxy.ta && !typewriterMode && !selection.dragging) {
    const index = editorState.activeBlock
    requestAnimationFrame(() => {
      if (
        docState.curId !== origin ||
        editorState.activeBlock !== index ||
        navigation !== editorState.v.navigationVersion ||
        document.activeElement !== proxy.ta ||
        proxy.ime.isComposing ||
        editorState.wholeDoc ||
        selection.spanSel ||
        typewriterMode ||
        !editorState.v.nodeAt(index)
      )
        return
      const caret = caretEl.getBoundingClientRect()
      if (caret.height < 1) return
      const box = scroller.getBoundingClientRect()
      if (caret.bottom > box.bottom - 18) scroller.scrollTop += caret.bottom - box.bottom + 36
      else if (caret.top < box.top + 8) scroller.scrollTop -= box.top + 24 - caret.top
    })
  }
  // patch 后下一帧再量，避免 innerHTML 当帧测空导致丢光标。
  scheduleDrawCaret()
  updateDirtyUI()
  scheduleDocInfo()
  scheduleIdle()
  scheduleMathBar()
}
