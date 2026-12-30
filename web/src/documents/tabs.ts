import { resetImageAccess } from '../image-policy'
import { maybeOfferDraft } from './drafts'
import { updateTitle, saveTab, renameCurrentDoc } from './actions'
import { srcModeOn, selection, editorState, editTail, seedTabHistory } from '../editor/session'
import { sourceOf } from '../editor/block-source'
import { proxy } from '../editor/instance'
import type { Tab } from '../app/types'
import { clearImeOverlay } from '../editor/composition'
import { clearImageSelection } from '../editor/images'
import { clearCellRange } from '../editor/tables'
import { tabs, docState, cur } from './session'
import { documentName, titleStem } from '../document-title'
import { clearSpan } from '../editor/selection'
import { slashMenu, wikilinkMenu } from '../editor/completion'
import { clearInlineReveal, drawCaret } from '../editor/caret'
import { overlayState } from '../editor/overlay'
import { typingState, beginEmptyEdit } from '../editor/typing'
import { searchState } from '../editor/search'
import { flushU16 } from '../virtual'
import { applyReading } from '../settings/reading'
import { readingPanel } from '../settings/reading-panel'
import { srcMode } from '../app/dom'
import { renderStats, statusState, updateDocInfo, updateDocStats, updateCrumb, updateDirtyUI } from '../app/status'
import { library } from '../library/sidebar'
import { refreshLibrary } from '../library/notes'
import { refreshOutline } from '../library/outline'
import { applyFocusMark, readOnly } from '../editor/modes'
import { focusInForeignField, modalLayerOpen } from '../editor/focus'
import { forgetPosition, rememberPosition, resumeEnd } from './position'
import { configState } from '../settings/preferences'
import { refreshBacklinks } from '../library/backlinks'
import { readSourceText, releaseSourceCopy, sourceState } from '../editor/source'
import { invoke } from '@tauri-apps/api/core'
import { normalizeSource, rawToNorm } from '../proxy'
import { activateBlock } from '../editor/activation'
import { visualStartOffset } from '../caret-entry'
import { closeDraft, closePrompt, askSave, tabTitle, clearProtection, retireDraft } from './lifecycle'
import { canClose } from '../save-state'
import { recordTabClose } from '../command-preferences'
import { dropImgBytes } from '../editor/media'
import { newDoc } from './open'
import { welcomeState, updateWelcome } from '../app/welcome'
import { type TabInfo, renderTabs } from '../ui'

let gotoGen = 0
let dockFrame = 0
/** 切到某个标签页（重建视图 + 恢复光标状态）。 */
export async function gotoTab(id: string): Promise<void> {
  clearImageSelection()
  clearCellRange()
  const target = tabs.find((t) => t.id === id)
  if (!target) return
  const gen = ++gotoGen
  const stale = () => gen !== gotoGen || docState.curId !== id
  const switched = id !== docState.curId
  if (switched) {
    seedTabHistory(target.id)
    const previous = cur()
    resetImageAccess(target.id)
    window.dispatchEvent(new Event('mo-tab-changed'))
    const previousFailure = document.getElementById('fail-toast')
    if (previousFailure) previousFailure.hidden = true
    snapshot()
    document.getElementById('draft-banner')?.remove()
    selection.dragSeq++
    selection.dragging = false
    selection.dragBlock = -1
    clearSpan()
    slashMenu.hide()
    wikilinkMenu.hide()
    clearInlineReveal()
    overlayState.lastCaretGeom = null
    proxy.setValue('', 0)
    typingState.inputRun = undefined
    if (srcModeOn && !editorState.srcComposing) {
      // snapshot 已记录旧光标。新稿读取期间不显示、不接收旧文稿的源码。
      srcMode.pages?.close()
      srcMode.inert = false
      srcMode.readOnly = true
      srcMode.value = ''
      sourceState.srcRaw = sourceState.srcNorm = ''
    }
    docState.curId = id
    if (previous) {
      // 在源码里全选后切走，隐藏标签只需记住选区末端。待提交的差分仍保留原始基线。
      if (previous.whole && previous.fullRaw.length >= 1024 * 1024 && !editTail.has(previous.id)) {
        previous.wholeExtent = previous.fullRaw.length
        previous.fullRaw = previous.activeRaw = ''
        previous.activeNorm = '\ufffc'
      }
      releaseSourceCopy(previous)
      if (previous.byteLen >= 8 * 1024 * 1024) {
        void invoke('trim_document_cache', { tab: previous.id }).catch(() => {})
      }
    }
    restore(target)
    searchState.searchHits = []
    searchState.searchBind = null
    searchState.searchCur = -1
  }
  editorState.v.commitU16()
  flushU16(target.blocks, target.u16)
  // 接下来的 setBlocks 会按新设置测量、建立高度表，不再给同一篇排第二次。
  applyReading(target.reading, false)
  readingPanel.current?.refresh()
  const position = switched ? target.position : undefined
  const click = selection.dragSeq
  const navigation = editorState.v.navigationVersion
  const rev = target.rev
  const untouched = () => !stale() && click === selection.dragSeq && target.rev === rev &&
    !editTail.has(id) && !proxy.ime.isComposing && !editorState.srcComposing
  editorState.v.setFrontMatterOpen(target.fmOpen ?? false)
  editorState.v.setBlocks(target.blocks, !switched, switched ? position ?? { index: 0, offset: 0 } : undefined)
  statusState.docCharsCache = -1
  statusState.lastSavedAt = target.savedAt
  await editorState.v.whenSettled()
  if (stale()) return
  // 图表、表格和长段实测高度可能超过首轮估值。用户已滚动或输入则不再校正。
  if (position && untouched() && navigation === editorState.v.navigationVersion) {
    editorState.v.restoreViewport(position)
    editorState.v.update()
  }
  updateTitle()
  renderTabBar()
  updateDocInfo()
  updateDocStats()
  library.setActive(docState.docPath)
  updateCrumb()
  applyFocusMark()
  if (position && !target.whole && untouched()) {
    const end = await resumeEnd(target, position)
    if (!untouched()) return
    if (end) target.paragraphEnd = end
    const index = end ? target.blocks.length : position.block
    const src = end ? '' : await sourceOf(index, id)
    if (!untouched() || src === null) return
    const at = end ? 0 : Math.max(visualStartOffset(src, target.blocks[index]?.kind ?? 0), position.raw)
    const focus = !readOnly && !modalLayerOpen() && !focusInForeignField()
    await activateBlock(index, src, at, focus && !srcModeOn, false, true)
    if (stale()) return
    target.activeBlock = editorState.activeBlock
    target.caretRaw = editorState.caretRaw
    target.activeRaw = editorState.activeRaw
    target.activeNorm = editorState.activeNorm
  }
  if (srcModeOn) {
    const start = editorState.v.metaAt(target.activeBlock)?.u16_start ?? target.paragraphEnd?.offset ?? 0
    const at = start + target.caretRaw
    if (target.byteLen >= 1024 * 1024 && srcMode.pages) {
      do {
        await editTail.get(id)
        if (stale() || !srcModeOn) return
      } while (editTail.has(id))
      await srcMode.pages.show(id, { start:at, end:at, direction:'none' })
      if (stale() || !srcModeOn) return
      target.fullRaw = sourceState.srcRaw = sourceState.srcNorm = ''
    } else {
      let raw: string
      for (;;) {
        await editTail.get(id)
        if (stale() || !srcModeOn) return
        const rev = target.rev
        raw = await readSourceText(id)
        if (stale() || !srcModeOn) return
        if (rev === target.rev && !editTail.has(id)) break
      }
      sourceState.srcRaw = target.fullRaw = raw
      sourceState.srcNorm = normalizeSource(raw)
      srcMode.value = sourceState.srcNorm
      const pos = rawToNorm(raw, at)
      srcMode.setSelectionRange(pos, pos)
    }
    target.wholeExtent = undefined
    target.whole = editorState.wholeDoc = false
    srcMode.readOnly = readOnly
    if (position && untouched()) {
      if (position.sourceTop !== undefined) srcMode.scrollTop = position.sourceTop
      if (!readOnly && !modalLayerOpen() && !focusInForeignField()) {
        const input = editorState.viewMode === 'source' || position.sourceTop !== undefined ? srcMode : proxy.ta
        input.focus({ preventScroll: true })
      }
    }
    if (editorState.viewMode === 'split' && target.activeBlock >= 0) {
      proxy.setValue(target.activeNorm, rawToNorm(target.activeRaw, target.caretRaw))
    }
  } else if (target.whole) {
    editorState.wholeDoc = true
    editorState.activeBlock = -1
    editorState.activeRaw = target.fullRaw
    editorState.activeNorm = target.wholeExtent ? '\ufffc' : normalizeSource(target.fullRaw)
    editorState.caretRaw = target.wholeExtent ?? editorState.activeRaw.length
    proxy.selectDocument(editorState.activeNorm)
  } else if (!position && target.activeBlock >= 0) {
    const src = await sourceOf(target.activeBlock, id)
    if (stale() || src === null) return
    await activateBlock(target.activeBlock, src, target.caretRaw)
    if (stale()) return
  } else if (!position && target.blocks.length) {
    // 新打开的非空文件尚无光标，先在首个可见块绑定本标签的输入框。
    const index = Math.max(0, editorState.v.viewportBlock())
    const src = await sourceOf(index, id)
    if (stale() || src === null) return
    // 首次打开非空文稿时，光标和实际接收输入法事件的文本框必须同时就位。
    // 等待正文期间用户可能已经进入查找框、对话框或其他控件。
    const focus = document.activeElement === document.body && !readOnly && !modalLayerOpen()
    await activateBlock(index, src, visualStartOffset(src, editorState.v.metaAt(index)?.kind ?? 0), focus)
    if (stale()) return
  }
  if (switched && target.unresolvedDraft && !target.dirty) void maybeOfferDraft(target)
  if (switched && !target.blocks.length && !srcModeOn && !editorState.wholeDoc) beginEmptyEdit()
  // 首屏和输入框先就位。让浏览器有机会绘制，再启动可能昂贵的目录扫描。
  // 冷启动时 applyPrefs 已负责首次大纲，避免重复渲染。
  const refreshDock = welcomeState.shellReady
  // 被遮挡的窗口可能几分钟不绘制。只为仍然活动的最后一份稿件保留一次侧栏刷新。
  if (dockFrame) cancelAnimationFrame(dockFrame)
  dockFrame = requestAnimationFrame(() => {
    dockFrame = 0
    if (stale()) return
    void refreshLibrary()
    if (refreshDock) void refreshOutline()
    if (configState.prefs.showSidebar && configState.prefs.sidebarTab === 'backlinks') void refreshBacklinks()
  })
  // 切回一个全选态的标签：重新画全选带并藏掉光标。
  applyFocusMark()
  drawCaret()
}

/** 关闭前分别确认已有文件的修改和未落盘的草稿。 */
export async function closeTab(id: string, reason: 'user' | 'trash' = 'user'): Promise<boolean> {
  if (closePrompt || closeTab.busy) return false
  closeTab.busy = true
  let archived = false
  try {
    const closing = closeOneTab(id)
    // ⌘W 紧接 ⇧⌘T 时只等待这一张标签。取消、失败、回收或未命名都不能误开旧记录。
    closeTab.pending = closing.then(ok => ok && archived, () => false)
    return await closing
  } catch (e) {
    renderStats(`关闭标签失败：${String(e)}`)
    return false
  } finally {
    closeTab.busy = false
    closeTab.pending = undefined
  }

  async function closeOneTab(id: string): Promise<boolean> {
    const t = tabs.find((x) => x.id === id)
    if (!t) return true
    const pause = () => {
      renderStats('文稿已变化，已暂停关闭标签')
      return false
    }
    if (t.savingDone) await t.savingDone
    await editTail.get(t.id)
    if (!tabs.includes(t) || t.saving || editTail.has(t.id)) return pause()
    let discardedRev: number | undefined
    if (t.dirty) {
      if (t.id !== docState.curId) await gotoTab(t.id)
      if (!tabs.includes(t) || docState.curId !== id || editTail.has(id)) return pause()
      const { rev, path } = t
      const choice = await askSave(tabTitle(t), !!t.restoredPending, !t.path)
      if (choice === 'cancel') return false
      if (!tabs.includes(t) || docState.curId !== id || t.path !== path ||
          t.rev !== rev || editTail.has(id)) return pause()
      if (choice === 'save') {
        if (!(await saveTab(t))) return false
      } else {
        if (choice === 'keep' || choice === 'trash') {
          const valid = () => tabs.includes(t) && t.rev === rev && !t.path && !editTail.has(id) && !t.saving
          if (!await closeDraft(t, choice === 'trash', valid) || !valid()) return pause()
        }
        discardedRev = rev
      }
    }
    if (!tabs.includes(t) || t.saving || !canClose(t, editTail.has(id), discardedRev)) return pause()
    if (reason !== 'trash') rememberPosition(t)
    // 关闭命令发出后，渲染器可能还在等待最后一次视口读取。
    t.closing = true
    let closed: boolean
    try {
      closed = await invoke<boolean>('close_document', { tab: id })
    } catch (error) {
      t.closing = false
      if (cur() === t) editorState.v.update()
      throw error
    }
    if (discardedRev !== undefined && t.path) void retireDraft(t)
    dropImgBytes(id)
    const i = tabs.indexOf(t)
    if (i < 0) return true
    tabs.splice(i, 1)
    // 已关闭标签可能仍被一次异步检查引用，及时解除大数组和全文的引用。
    t.blocks = []
    t.sourceChange = undefined
    t.activeRaw = t.activeNorm = t.fullRaw = ''
    if (closed && t.path) {
      if (reason === 'trash') forgetPosition(t.path)
      const enabled = configState.prefs.recordRecent && !configState.settings.recent_hidden
      recordTabClose(t.path, reason, enabled)
      archived = enabled && reason === 'user'
    }
    clearProtection(t)
    if (docState.curId === id) {
      docState.curId = ''
      const next = tabs[Math.min(i, tabs.length - 1)]
      if (next) await gotoTab(next.id)
      else {
        // 关掉最后一个标签：回到欢迎页（不是永久压在空白未命名页后面）。
        await newDoc(false)
        welcomeState.welcomeDismissed = false
        updateWelcome()
      }
    }
    renderTabBar()
    return true
  }
}

closeTab.busy = false
closeTab.pending = undefined as Promise<boolean> | undefined

/** 标签栏。 */
export function renderTabBar() {
  const host = document.querySelector<HTMLElement>('#tabs')!
  const names = tabs.map(t => titleStem(documentName(t)))
  const groups = new Map<string, number[]>()
  names.forEach((name,i) => groups.set(name, [...(groups.get(name) ?? []), i]))
  const infos: TabInfo[] = tabs.map((t,i) => {
    const group = groups.get(names[i])!
    let title = names[i]
    if (group.length > 1) {
      const dirs = t.path.split(/[\\/]/).slice(0,-1)
      const other = group.filter(j => j !== i).map(j => tabs[j].path.split(/[\\/]/).slice(0,-1))
      let depth = 1
      while (depth <= dirs.length && other.some(d => d.slice(-depth).join('/') === dirs.slice(-depth).join('/'))) depth++
      title += depth <= dirs.length ? ' · ' + dirs.slice(-depth).join('/') : ' ' + (group.indexOf(i)+1)
    }
    return { id: t.id, title, dirty: t.dirty, untitled: !t.path }
  })
  renderTabs(
    host,
    infos,
    docState.curId,
    (id) => void gotoTab(id),
    (id) => void closeTab(id),
    (id, inline) => { if (docState.curId === id) void renameCurrentDoc(inline) },
  )
  updateDirtyUI()
}

/** 把模块级的"当前文档"状态存进标签页对象（切走前调用）。 */
function snapshot() {
  const t = cur()
  if (!t) return
  t.dirty = docState.dirty
  t.path = docState.docPath
  t.activeBlock = editorState.activeBlock
  t.activeRaw = editorState.activeRaw
  t.activeNorm = editorState.activeNorm
  t.caretRaw = editorState.caretRaw
  t.titleBase = docState.titleBase
  t.whole = editorState.wholeDoc
  rememberPosition(t)
}

/** 从标签页对象恢复"当前文档"状态（切进来时调用）。 */
function restore(t: Tab) {
  docState.dirty = t.dirty
  docState.docPath = t.path
  editorState.activeBlock = t.activeBlock
  editorState.activeRaw = t.activeRaw
  editorState.activeNorm = t.activeNorm
  overlayState.paintBaseRaw = t.activeRaw
  editorState.caretRaw = t.caretRaw
  docState.titleBase = t.titleBase
  editorState.wholeDoc = t.whole
  clearImeOverlay(false)
  overlayState.deferredPatch = null
}
