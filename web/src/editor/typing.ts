import { srcModeOn, takeMergeSeed, mergeOpenTabs, editorState, editTail, enqueueTabEdit } from './session'
import { noteLatency, showDiag, renderStats } from '../app/status'
import { ui, srcMode } from '../app/dom'
import { eolOf, blockMeta } from './block-source'
import { proxy } from './instance'
import { cur, tid, tabs, docState } from '../documents/session'
import { drawCaret } from './caret'
import { welcomeState, updateWelcome } from '../app/welcome'
import { type BurstReason, isNoopEdit, burstMode } from '../edit-burst'
import { normalizeSource, diff, normToRaw, rawToNorm } from '../proxy'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from '../app/types'
import { sourceState } from './source'
import { applyEdit } from './patch'
import { latWindow } from './timing'
import { median } from '../diagnostics/metrics'
import { refreshSlashMenu, refreshWikilinkMenu } from './completion'

/** 编辑路径的分段耗时（诊断用）：每次编辑记 [invoke 往返, applyEdit] 毫秒。 */
export const editTimings: number[] = []

/** 空文档没有块。点进来或新建之后，从偏移 0 开始打字。 */
export function beginEmptyEdit() {
  editorState.wholeDoc = true
  editorState.activeBlock = -1
  editorState.activeRaw = ''
  editorState.activeNorm = ''
  editorState.caretRaw = 0
  const t = cur()
  if (t) {
    t.activeBlock = -1
    t.activeRaw = ''
    t.activeNorm = ''
    t.caretRaw = 0
    t.fullRaw = ''
    t.whole = true
  }
  proxy.setValue('', 0)
  proxy.ta.focus({ preventScroll: true })
  drawCaret()
  if (welcomeState.shellReady && ui.welcome && !ui.welcome.hidden) updateWelcome(true)
  // reduced-motion 下 visibility 也参与 0.01ms 过渡：同 tick focus 可能被拒，下一帧再确认焦点。
  requestAnimationFrame(() => {
    if (editorState.wholeDoc && !proxy.ime.isComposing) proxy.ta.focus({ preventScroll: true })
  })
}

/**
 * 连续键入时代理框仍持有拆段前的整段。直到最后一个 IPC 落地，所有后续
 * 差分都相对于同一段原文和起点。不能相对新生成的后一块再插入整段。
 */
type InputRun = { tab: string; start: number; raw: string; whole: boolean; tail?: Promise<void> }

export const typingState = {
  inputRun: undefined! as InputRun | undefined,
}

export function queueTyping(value: string, t0: number, reason: BurstReason = 'input', caretAfter?: number) {
  const tab = tid()
  const block = editorState.activeBlock
  let run = typingState.inputRun
  if (!run || run.tab !== tab || !run.tail || run.tail !== editTail.get(tab)) {
    const start = editorState.wholeDoc ? 0 : blockMeta(tab, block)?.u16_start
    if (start === undefined) return
    run = {
      tab,
      start,
      raw: editorState.wholeDoc ? (cur()?.fullRaw ?? '') : editorState.activeRaw,
      whole: editorState.wholeDoc,
    }
  }
  const session = run
  typingState.inputRun = session
  editorState.lastEdit = enqueueTabEdit(tab, () => commitInput(tab, block, session.whole, value, t0, reason, session, caretAfter))
  session.tail = editTail.get(tab)
  const tail = session.tail
  void tail?.then(() => {
    if (typingState.inputRun === session && session.tail === tail) typingState.inputRun = undefined
  })
}

/**
 * 用这一笔执行时已经确认的源码做差分。
 * 全文模式替换的是差分区间，不能拿插入的那几个字去盖掉整篇。
 */
export async function commitInput(
  tab: string,
  block: number,
  whole: boolean,
  value: string,
  t0: number,
  reason: BurstReason = 'input',
  session?: InputRun,
  caretAfter?: number,
) {
  const t = tabs.find((x) => x.id === tab)
  if (!t) return
  if (!session && !whole && block < 0) return
  const onScreen = tab === docState.curId
  const baseRaw = session?.raw ?? (whole ? t.fullRaw : onScreen ? editorState.activeRaw : t.activeRaw)
  const baseNorm = normalizeSource(baseRaw)
  const d = diff(baseNorm, value, caretAfter)
  // 空 no-op：不发给 Rust（edit 仍会压入空撤销帧，F9/F10）。
  if (!d || isNoopEdit(baseNorm, d)) return
  const localStart = normToRaw(baseRaw, d.start)
  const localEnd = normToRaw(baseRaw, d.end)
  const origin = session?.start ?? (whole ? 0 : blockMeta(tab, block)?.u16_start)
  if (origin === undefined) return
  const start = origin + localStart
  const end = origin + localEnd
  const inserted = d.text.replace(/\n/g, eolOf(baseRaw))
  // 连续单字键入/退格合并为一帧撤销；IME 确认（含单字）、单字粘贴、换行、选区替换不合并。
  // 切标签回来后的第一笔可合并形状用 seed：断旧链 + 本帧开新链（后续单字并入本帧，且不并切走前旧帧）。
  const seed = takeMergeSeed()
  const mode = burstMode(reason, baseNorm, d, seed)
  const merge = mode === 'merge'
  const mergeSeed = mode === 'seed'
  const now = performance.now()
  const out = await invoke<EditOut>('edit', {
    tab,
    start,
    end,
    text: inserted,
    merge,
    mergeSeed,
    ...(reason === 'placeholder' ? { placeholder: true } : {}),
  })
  const updated = baseRaw.slice(0, localStart) + inserted + baseRaw.slice(localEnd)
  if (session) session.raw = updated
  if (whole) {
    t.fullRaw = updated
    if (onScreen && tab === docState.curId && srcModeOn) {
      sourceState.srcRaw = updated
      sourceState.srcNorm = normalizeSource(updated)
      srcMode.value = sourceState.srcNorm
    }
  }
  // 分栏：右侧 WYSIWYG 编辑后，左侧源码窗/全文基线也要同步（否则之后再点左侧输入会按旧全文算偏移写错位置）。
  if (!whole && tab === docState.curId && srcModeOn) {
    const baseFull = t.fullRaw
    if (baseFull) {
      // textarea 的偏移按 LF 计，块起点和 IPC 区间按原文（可能含 CRLF）计。
      const from = rawToNorm(baseFull, origin) + d.start
      const to = from + d.end - d.start
      const after = from + d.text.length
      const direction = srcMode.selectionDirection
      const s0 = srcMode.selectionStart ?? 0
      const e0 = srcMode.selectionEnd ?? s0
      t.fullRaw = baseFull.slice(0, start) + inserted + baseFull.slice(end)
      sourceState.srcRaw = t.fullRaw
      sourceState.srcNorm = normalizeSource(sourceState.srcRaw)
      srcMode.value = sourceState.srcNorm
      if (document.activeElement !== srcMode) {
        const map = (pos: number) =>
          pos >= to ? after + pos - to : pos > from ? after : pos
        srcMode.setSelectionRange(map(s0), map(e0), direction ?? undefined)
      }
    }
  }
  const tInvoke = performance.now()
  applyEdit(out, false, tab, value)
  // merge 并入/延续链；seed 以本帧开新链：两种情况下该标签的 Rust merge_tail 都可能非空。
  if (mode !== 'off') mergeOpenTabs.add(tab)
  if (editTimings.length >= 2048) editTimings.splice(0, 1024)
  editTimings.push(tInvoke - now, performance.now() - tInvoke)
  noteLatency(performance.now() - t0)
  if (tab === docState.curId && showDiag) {
    renderStats(`按键→上屏 ${median(latWindow).toFixed(1)} ms (n=${latWindow.length})`)
  }
  if (tab === docState.curId) {
    const caret = rawToNorm(editorState.activeRaw, editorState.caretRaw)
    refreshSlashMenu(editorState.activeNorm, caret)
    void refreshWikilinkMenu(editorState.activeNorm, caret)
  }
}
