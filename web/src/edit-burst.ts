/**
 * 输入 burst 能否并入上一帧撤销（Rust `Editor::edit_with_merge` 的合并链）。
 *
 * 只有「无换行的单字符纯插入 / 无换行的单字符纯删除」参与合并；
 * 粘贴多字、选区替换、换行、结构编辑（Enter/Tab/命令/拖动等不走这里）必须切开撤销帧。
 */
export function isBurstEdit(
  baseNorm: string,
  d: { start: number; end: number; text: string },
): boolean {
  const removed = baseNorm.slice(d.start, d.end)
  if (d.text === '') {
    if (!removed || /[\r\n]/.test(removed)) return false
    return [...removed].length === 1
  }
  if (removed.length > 0 || /[\r\n]/.test(d.text)) return false
  return [...d.text].length === 1
}

/** 输入来源是否允许并入上一帧：只有真正的连续键入（非 IME 确认、非粘贴）才合并。 */
export type BurstReason = 'input' | 'ime-confirm' | 'paste' | 'placeholder' | 'selection'

/**
 * 一次 edit 的合并模式（与 Rust `MergeMode` 三态对应）：
 * - `off`：单独成帧并清合并链（IME 确认、粘贴、多字/换行/选区替换、结构编辑）；
 * - `merge`：连续单字键入/删字 → 并入上一帧（没有链时 Rust 会以本帧开新链）；
 * - `seed`：切标签回来后第一笔可合并形状——断旧链、本帧作新链首帧，
 *   于是 `c`+`d`+`e` 是同一帧，而不把切走前 A 的 `ab` 并进来。
 */
export type BurstMode = 'off' | 'merge' | 'seed'

export function burstMode(
  reason: BurstReason,
  baseNorm: string,
  d: { start: number; end: number; text: string },
  seed = false,
): BurstMode {
  if (reason !== 'input' || !isBurstEdit(baseNorm, d)) return 'off'
  return seed ? 'seed' : 'merge'
}

export function burstMerge(
  reason: BurstReason,
  baseNorm: string,
  d: { start: number; end: number; text: string },
): boolean {
  return burstMode(reason, baseNorm, d) === 'merge'
}

/** 空 no-op 编辑（base 区间与替换文本相同）：不要发给 Rust，避免压入空撤销帧。 */
export function isNoopEdit(
  baseNorm: string,
  d: { start: number; end: number; text: string },
): boolean {
  return baseNorm.slice(d.start, d.end) === d.text
}
