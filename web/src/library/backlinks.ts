import { pickNotesRoot } from './actions'
import { cur, docState } from '../documents/session'
import { backlinksPanel } from './sidebar'
import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import type { BacklinkHit } from '../backlinks'
import { editorState } from '../editor/session'
import { jumpTo } from '../editor/search'
import { renderStats } from '../app/status'

// --- M6.2 大纲 / 反向链接 / 导图演示 ------------------------------------

let backlinksGen = 0
export async function refreshBacklinks(): Promise<void> {
  const gen = ++backlinksGen
  const path = cur()?.path || docState.docPath
  if (!path) {
    backlinksPanel.setEmpty('先打开一篇有路径的文档，才能查反向链接。')
    return
  }
  const root = configState.settings.notes_root
  if (!root) {
    backlinksPanel.setEmpty('还没有笔记库。选择一个文件夹后，侧栏会列出里面的笔记。', {
      label: '选择笔记库文件夹',
      run: () => void pickNotesRoot(),
    })
    return
  }
  try {
    const hits = await invoke<BacklinkHit[]>('find_backlinks', { target: path, expectedRoot: root })
    // 慢扫描回来时已切了文档/取消选择：丢弃过期结果，避免串台。
    if (root !== configState.settings.notes_root || gen !== backlinksGen || (cur()?.path || docState.docPath) !== path) return
    const label = path.split(/[\\/]/).pop() || path
    backlinksPanel.setItems(hits, label)
  } catch (e) {
    if (root !== configState.settings.notes_root || gen !== backlinksGen) return
    backlinksPanel.setEmpty(`扫描失败：${String(e)}`)
  }
}

/** 按 1-based 行号跳到对应块（反向链接定位）。 */
export async function jumpToDocLine(line1: number): Promise<void> {
  try {
    await editorState.v.whenSettled()
    const n = editorState.v.metaCount()
    if (n === 0) return
    let block = 0
    for (let i = 0; i < n; i++) {
      const m = editorState.v.metaAt(i)
      if (!m) continue
      if (m.start_line <= line1) block = i
      else break
    }
    const meta = editorState.v.metaAt(block)
    await jumpTo(block, meta?.u16_start ?? 0, true)
  } catch (e) {
    renderStats(`定位失败：${String(e)}`)
  }
}
