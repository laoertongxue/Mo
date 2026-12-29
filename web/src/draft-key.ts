/** 草稿键：恢复的未命名草稿沿用旧 key，避免新 tab 的 t1/t2 覆盖另一份草稿。 */

export type DraftKeyTab = {
  id: string
  path: string
  /** 从旧草稿恢复时绑定原 key；保存/离开后清空。 */
  draftKeyOverride?: string
}

/** 与原 main.ts 相同的 32 位 FNV-1a，保持已有「有路径草稿」key 兼容。 */
export function draftKeyForPath(path: string): string {
  let h = 2166136261
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `p${(h >>> 0).toString(16)}`
}

// 标签序号会在重启后复用。每个新标签独立分配，恢复旧稿仍优先使用原键。
const untitledKeys = new WeakMap<DraftKeyTab, string>()

export function draftKeyFor(t: DraftKeyTab): string {
  if (t.path) return draftKeyForPath(t.path)
  if (t.draftKeyOverride?.startsWith('untitled-')) return t.draftKeyOverride
  let key = untitledKeys.get(t)
  if (!key) {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    key = 'untitled-' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
    untitledKeys.set(t, key)
  }
  return key
}

/** 恢复未命名草稿时复用哪个空标签：第一个无路径、不脏、尚无块的未命名 tab。 */
export function pickReusableUntitledTab<
  T extends { id: string; path: string; dirty: boolean; blocks: unknown[]; draftKeyOverride?: string; restoredPending?: boolean; draftTitle?: string },
>(tabs: T[]): T | undefined {
  return tabs.find((t) => !t.path && !t.draftTitle && !t.draftKeyOverride && !t.restoredPending && !t.dirty && t.blocks.length === 0)
}

/** 另存为成功/重命名/丢弃时要清理的草稿键：旧 key（可能是恢复绑定的 override）与新路径键去重。 */
export function draftKeysToRetire(oldKey: string, newPath: string): string[] {
  return [...new Set([oldKey, draftKeyForPath(newPath)])]
}
