import { proxy } from '../editor/instance'
import { invoke } from '@tauri-apps/api/core'
import type { OutlineItem } from './types'
import { tid } from '../documents/session'
import { mindmapView, presentView } from '../library/sidebar'
import { jumpTo } from '../editor/search'
import { renderStats } from './status'
import { slidesFromDoc } from '../present'
import { editorState } from '../editor/session'
import { srcMode } from './dom'

export async function openMindmap(): Promise<void> {
  try {
    const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
    mindmapView.open(
      items.map((o) => ({ level: o.level, text: o.text, block: o.block })),
      (block) => {
        mindmapView.close()
        void jumpTo(block, 0)
      },
    )
  } catch (e) {
    renderStats(`导图失败：${String(e)}`)
  }
}

export async function openPresent(): Promise<void> {
  try {
    const text = await invoke<string>('get_document_text', { tab: tid() })
    const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() })
    presentView.open(slidesFromDoc(text, items))
  } catch (e) {
    renderStats(`演示失败：${String(e)}`)
  }
}

export function closeModeViews(): void {
  const had = mindmapView.visible || presentView.visible
  if (mindmapView.visible) mindmapView.close()
  if (presentView.visible) presentView.close()
  if (had) {
    if (editorState.viewMode === 'source') srcMode.focus({ preventScroll: true })
    else proxy.ta.focus({ preventScroll: true })
  }
}
