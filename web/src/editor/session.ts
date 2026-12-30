import type { SpanSel } from '../editor-context'
import type { Virtualizer } from '../virtual'

export type ViewMode = 'wysiwyg' | 'source' | 'split'

type HistoryVisit = { id: string; pending: boolean; lastInput?: number }

class EditorState {
  // 控件持有的标签访问身份只随标签切换变化。输入合并边界另存，不能令正在拖动的控件失效。
  historyVisit?: HistoryVisit
  inputBurst?: HistoryVisit
  dispatchVisit?: HistoryVisit | null
  viewMode: ViewMode = 'wysiwyg'
  srcComposing = false
  splitLastSource = false
  // main() 在创建文档和绑定输入之前安装虚拟滚动器。
  v!: Virtualizer
  activeBlock = -1
  // 块数本身是待输入的文末段，不能加入真实块表或参与导出。
  get atDocumentEnd(): boolean {
    return !this.wholeDoc && this.activeBlock > 0 && this.activeBlock === this.v.metaCount()
  }
  /** 当前块的**原始**源码（Rust 给的字节真相）。DOM 映射与发给 Rust 的偏移都用它。 */
  activeRaw = ''
  /** 当前块的规范化源码（textarea 持有它：HTML 规范会把 `\r\n` 换成 `\n`）。 */
  activeNorm = ''
  /** 光标在**原始**源码里的偏移。 */
  caretRaw = 0
  lastKeyDown = 0
  /** 最近一次编辑的 promise（自检要 await 它）。 */
  lastEdit: Promise<void> | null = null
  /** 整篇选中模式（Ctrl+A）：代理 textarea 持有全文。 */
  wholeDoc = false
}

export const editorState = new EditorState()

/** 每个标签一条队列：下一笔差分用上一笔已经确认的源码。 */
export const editTail = new Map<string, Promise<void>>()
/** 在途编辑笔数：>0 时 selectionchange 少画、ASCII 走 pending 填 IPC 缝。 */
export let editInflight = 0

export function enqueueTabEdit(tab: string, job: () => Promise<void>): Promise<void> {
  const prev = editTail.get(tab) ?? Promise.resolve()
  editInflight++
  // 入队时固定本次访问。即使甲→乙→甲，旧队列也不能消费新访问的首笔。
  const visit = editorState.inputBurst ?? editorState.historyVisit
  const dispatch = () => {
    const previous = editorState.dispatchVisit
    editorState.dispatchVisit = visit?.id === tab ? visit : null
    try {
      // commitInput / commitSource 均在第一次 await 前取标记，不跨 IPC 持有上下文。
      return job()
    } finally {
      editorState.dispatchVisit = previous
    }
  }
  const run = prev.then(dispatch, dispatch).finally(() => {
    editInflight = Math.max(0, editInflight - 1)
  })
  // 已结束的队列不再标记为在途。较早的任务不能移除后续输入。
  const done = () => {
    if (editTail.get(tab) === tail) editTail.delete(tab)
  }
  const tail = run.then(done, done)
  editTail.set(tab, tail)
  return run
}

/**
 * 切标签后的下一笔 edit 要断旧合并链：Rust 的合并链是 per-Editor 的，
 * 不断的话回 A 再打一个字会把切走前 A 的 burst 一起合并（一次撤销删掉切走前的字）。
 * 第四轮起不是简单 `merge=false`（那会把回来后第一字孤立成帧），而是 one-shot `seed`：
 * `merge=false` 断旧链 + 本次单字作为新链首帧，后续 `c`+`d`+`e` 仍并成一帧 `cde`。
 * 只有目标标签还有未闭合的合并链时才 seed（新标签/刚 IME 确认/刚撤销后没有链，不必特殊处理）。
 */
export const mergeOpenTabs = new Set<string>()
export function takeMergeSeed(): boolean {
  const visit = editorState.dispatchVisit === undefined ? editorState.inputBurst ?? editorState.historyVisit : editorState.dispatchVisit
  if (!visit) return false
  const now = performance.now()
  const paused = visit.lastInput !== undefined && now - visit.lastInput > 1500
  visit.lastInput = now
  if (!visit.pending && !paused) return false
  visit.pending = false
  // 到本笔执行时，切走前的输入才保证已经落地。
  const { id } = visit
  const mergeSeedNext = mergeOpenTabs.has(id)
  return mergeSeedNext
}

export function seedTabHistory(id: string) {
  editorState.historyVisit = { id, pending: true }
  editorState.inputBurst = editorState.historyVisit
}

export function splitInputBurst(id: string) {
  if (editorState.historyVisit?.id === id) editorState.inputBurst = { id, pending: true }
}

export const selection = {
  /** 跨块选择状态；同块里的选择交给 textarea。类型与排序见 editor-context.ts。 */
  spanSel: null as SpanSel | null,
  dragging: false,
  dragSeq: 0,
  dragBlock: -1,
  dragRaw: 0,
}

export let srcModeOn = false
export function setSourceVisible(visible: boolean) {
  srcModeOn = visible
}
