import type { Tab } from '../app/types'

export const docState = {
  /** 当前文档的路径（空 = 还没打开）。 */
  docPath: '',
  /** 有未保存的改动（标题上显示 ●）。 */
  dirty: false,
  /** 自动同步进行中：防止同步触发保存、保存又触发同步。 */
  autoSyncing: false,
  titleBase: '墨',
  curId: '',
  tabSeq: 0,
}

// --- 标签页（M6 / FA.3）------------------------------------------------
export const tabs: Tab[] = []

export function cur(): Tab | null {
  return tabs.find((t) => t.id === docState.curId) ?? null
}
/** 当前标签页 id（发给 Rust 的每个命令都要带）。 */
export function tid(): string {
  return docState.curId
}
