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
import { standaloneImage } from './image-layout'
import { invoke } from './document-channel.ts'
import type { EditOut, ParagraphEnd } from '../app/types'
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
    t.wholeExtent = undefined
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
export type InputRun = {
  tab: string
  start: number
  raw: string
  whole: boolean
  wholeExtent?: number
  endPoint?: ParagraphEnd
  newParagraph?: boolean
  tail?: Promise<void>
  cell?: { value: string; at: number }
}

export const typingState = {
  inputRun: undefined! as InputRun | undefined,
}

/** 建表、加行和 Tab 的落点都属于当前输入队列，单纯换格无需改动文稿。 */
export function moveTableInput(value: string, at: number, write: boolean) {
  if (write) queueTyping(value, performance.now(), 'paragraph')
  const run = typingState.inputRun
  if (run?.tab === tid()) run.cell = { value, at }
}

export function queueTyping(value: string, t0: number, reason: BurstReason = 'input', caretAfter?: number) {
  const tab = tid()
  const block = editorState.activeBlock
  let run = typingState.inputRun
  if (!run || run.tab !== tab || !run.tail || run.tail !== editTail.get(tab)) {
    const endPoint = editorState.atDocumentEnd ? cur()?.paragraphEnd : undefined
    const start = editorState.wholeDoc ? 0 : endPoint?.offset ?? blockMeta(tab, block)?.u16_start
    if (start === undefined) return
    // 正文里的独立图片没有行内光标。撤销、重做后直接输入，应与图片分段，
    // 不能把文字塞进图片地址、宽度标记或对齐注释。连打仍使用同一个代理基准。
    const base = editorState.activeNorm
    if (!endPoint && !editorState.wholeDoc && (reason === 'input' || reason === 'ime-confirm' || reason === 'paste') &&
        /^\s*(?:!\[|<img\b)/i.test(base) && standaloneImage(base)) {
      const change = diff(base, value, caretAfter)
      if (change?.text && change.start === change.end && !change.text.startsWith('\n\n')) {
        value = base + '\n\n' + change.text
        caretAfter = value.length
        proxy.setValue(value, caretAfter)
        if (reason === 'input') reason = 'paragraph-input'
      }
    }
    run = {
      tab,
      start,
      endPoint,
      newParagraph: !!endPoint,
      raw: editorState.wholeDoc ? (cur()?.fullRaw ?? '') : editorState.activeRaw,
      whole: editorState.wholeDoc,
      wholeExtent: editorState.wholeDoc ? cur()?.wholeExtent : undefined,
    }
  }
  const session = run
  session.cell = undefined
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
  if ((!session && !whole && block < 0) || (session && session.start < 0)) return
  const onScreen = tab === docState.curId
  const baseRaw = session?.raw ?? (whole ? t.fullRaw : onScreen ? editorState.activeRaw : t.activeRaw)
  const baseNorm = normalizeSource(baseRaw)
  const extent = whole ? session?.wholeExtent : undefined
  let d
  if (extent !== undefined) {
    // 首笔覆盖 Rust 持有的完整区间。空字符串在此表示删除全文。
    d = { start: 0, end: 0, text: value }
    reason = 'selection'
  } else {
    d = diff(baseNorm, value, caretAfter)
    if (!d || isNoopEdit(baseNorm, d)) return
  }
  const localStart = normToRaw(baseRaw, d.start)
  const localEnd = normToRaw(baseRaw, d.end)
  const origin = session?.start ?? (whole ? 0 : blockMeta(tab, block)?.u16_start)
  if (origin === undefined) return
  const start = origin + localStart
  const end = extent ?? (origin + localEnd)
  // 分隔符只随首笔输入提交一次；快速连打的代理框只含新段文字。
  const prefix = session?.endPoint?.prefix ?? ''
  let typed = d.text.replace(/\n/g, session?.endPoint?.eol ?? eolOf(baseRaw))
  let inserted = prefix + typed
  // 连续单字键入/退格合并为一帧撤销；IME 确认（含单字）、单字粘贴、换行、选区替换不合并。
  // 切标签回来后的第一笔可合并形状用 seed：断旧链 + 本帧开新链（后续单字并入本帧，且不并切走前旧帧）。
  // 点空白 / 撤销图片排版后，自动补的分隔符和整串连打一起撤销。
  // 真正按 Enter、粘贴、组字确认仍是独立的编辑。
  if (session?.endPoint && reason === 'input') reason = 'paragraph-input'
  else if (!whole && reason === 'input' && d.start < d.end && d.text) reason = 'replacement-input'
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
    ...(reason === 'replacement-input' && mergeSeed && baseNorm.slice(d.start, d.end) !== '\u200b'
      ? { selectionBackward: false } : {}),
    ...(reason === 'placeholder' ? { placeholder: true } : {}),
  })
  // 首行块本身不含换行时无法推断全稿的 CRLF。以引擎实际增量校准本次
  // 拆行，避免紧跟的键按少一个字符的旧坐标写入，分栏镜像也使用真实行尾。
  if (d.text.includes('\n') && Number.isFinite(out.u16_delta)) {
    const length = out.u16_delta + end - start - prefix.length
    if (length !== typed.length) {
      const actual = d.text.replace(/\n/g, length > d.text.length ? '\r\n' : '\n')
      if (actual.length === length) {
        typed = actual
        inserted = prefix + actual
      }
    }
  }
  const updated = baseRaw.slice(0, localStart) + typed + baseRaw.slice(localEnd)
  if (session) {
    session.wholeExtent = undefined
    session.start += prefix.length
    session.endPoint = undefined
    session.raw = updated
  }
  if (onScreen && tab === docState.curId && srcModeOn && srcMode.pages?.active) {
    await srcMode.pages.reflect(start, end, inserted, out)
  } else if (whole) {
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
      const after = from + normalizeSource(prefix).length + d.text.length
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
  // Tab 可以在前一笔回包之前发生。此时值没变，旧回包也不能把光标挪回上一格。
  if (session?.cell?.value === value && normalizeSource(out.caret_source) === value)
    out.caret_u16 = normToRaw(out.caret_source, session.cell.at)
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
