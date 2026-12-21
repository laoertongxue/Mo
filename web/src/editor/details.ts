import { tid, docState } from '../documents/session'
import { mutateBlock } from './tables'
import { setDetailsOpenInSource, detailsCaretAfter } from '../details-source'
import { editorState } from './session'

// --- 输入接线 -----------------------------------------------------------

/**
 * `<details>` 的 open 写回块源码（真实编辑，可撤销/持久/重开保持）；运行时 memo 仍保留为兜底：
 * - 只读模式：不能写源码，用 memo 跨重渲染/重挂保留用户展开态；
 * - 写回在途（用户刚切换、edit 尚未落地重渲染）：memo 保证 DOM 不先折回；写回成功后清 memo，
 *   之后以源码 open 为准（撤销/重做/重开文档都跟源码，不被旧 memo 覆盖）。
 * key = 标签 id + 文档路径 + 块序号 + details 顺序 + summary 文本；改 summary/换文档/切标签不套旧态。
 */
const detailsOpenMemo = new Map<string, boolean>()
/** 程序性恢复（memo→DOM）写 open 时登记目标值：toggle 事件看到 d.open 仍等于它 → 是恢复，不写源码。 */
export const detailsProgrammatic = new WeakMap<HTMLDetailsElement, boolean>()
/** 写回在途计数：期间保留 memo 做过渡兜底；全部落地成功后删 memo，交给源码。 */
const detailsPending = new Map<
  string,
  { n: number; failed: boolean; outcome: 'none' | 'applied' | 'matched' | 'missing' }
>()
function detailsMemoKey(blkIndex: number, ord: number, summary: string): string {
  // 带标签 id：不同未保存标签 docPath 都是空串，不能把 A 的只读展开态套到 B 的同序号 details 上。
  return `${tid()}\u0000${docState.docPath}\u0000${blkIndex}\u0000${ord}\u0000${summary}`
}
function detailsSummary(d: HTMLDetailsElement): string {
  return d.querySelector(':scope > summary')?.textContent ?? ''
}
export function rememberDetailsOpen(blk: HTMLElement, target: HTMLDetailsElement): void {
  const idx = Number(blk.dataset.index)
  if (!Number.isFinite(idx)) return
  const all = Array.from(blk.querySelectorAll('details'))
  const ord = all.indexOf(target)
  if (ord >= 0) detailsOpenMemo.set(detailsMemoKey(idx, ord, detailsSummary(target)), target.open)
}
export function restoreDetailsOpen(el: HTMLElement, index: number): boolean {
  let changed = false
  const all = Array.from(el.querySelectorAll('details'))
  all.forEach((d, ord) => {
    const key = detailsMemoKey(index, ord, detailsSummary(d))
    if (!detailsOpenMemo.has(key)) return
    const want = detailsOpenMemo.get(key)!
    if (d.open !== want) {
      // 登记程序性目标：随后排队的 toggle 事件会看到 d.open === 目标 → 判为恢复，不写源码。
      detailsProgrammatic.set(d, want)
      d.open = want
      changed = true
    }
  })
  return changed
}

/**
 * 用户切换 `<details>` → 把 `open` 布尔属性写回该块源码（ord 按 DOM 文档序对真实开标签）。
 * 走 mutateBlock 的正常 edit 队列（Rust 重渲染后源码/索引都是新状态；可撤销）。
 * 纯属性展开不改正文：保留点击处光标（整块替换 edit 默认会把 caret 放块尾）。
 */
export function writeDetailsOpen(blk: HTMLElement, target: HTMLDetailsElement, idx: number): void {
  const tab = tid()
  const all = Array.from(blk.querySelectorAll('details'))
  const ord = all.indexOf(target)
  if (ord < 0) return
  const want = target.open
  const key = detailsMemoKey(idx, ord, detailsSummary(target))
  const pending = detailsPending.get(key) ?? { n: 0, failed: false, outcome: 'none' as const }
  pending.n++
  detailsPending.set(key, pending)
  let nextCaret: number | null = null
  const job = mutateBlock(
    idx,
    (src) => {
      const next = setDetailsOpenInSource(src, ord, want)
      if (next == null) {
        pending.outcome = 'missing'
        return src
      }
      if (next === src) {
        // 源码已经是目标态（典型：用户切换写回后重渲染出 `<details open>`，插入 DOM 的 details 又冒一次
        // 初始 toggle；或只读退出后闭合并关闭）。这不是编辑，但说明源码已是真相。
        pending.outcome = 'matched'
        return src
      }
      pending.outcome = 'applied'
      if (tab === docState.curId && !editorState.wholeDoc && idx === editorState.activeBlock)
        nextCaret = detailsCaretAfter(src, next, ord, editorState.caretRaw)
      return next
    },
    () => nextCaret,
  )
  const settle = (ok: boolean): void => {
    const p = detailsPending.get(key)
    if (!p) return
    if (!ok) p.failed = true
    p.n = Math.max(0, p.n - 1)
    if (p.n > 0) return
    detailsPending.delete(key)
    // 写回成功（applied）或源码本来就已是目标态（matched）且期间无失败 → 删 memo：
    // 之后源码为真相（撤销/重开/后续重渲染不被旧 memo 覆盖）。missing/失败则保留 memo 作兜底。
    if (ok && !p.failed && (p.outcome === 'applied' || p.outcome === 'matched')) detailsOpenMemo.delete(key)
  }
  void job.then(
    () => settle(true),
    () => settle(false),
  )
}
