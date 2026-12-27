import { applyPrefs, openNavigator } from './actions'
import { outlinePanel } from './sidebar'
import { invoke } from '@tauri-apps/api/core'
import type { OutlineItem } from '../app/types'
import { tid } from '../documents/session'
import { editorState } from '../editor/session'
import { configState, savePrefs } from '../settings/preferences'
import { navigationKeys, shortcutLabel } from '../shortcuts'

let outlineGeneration = 0

/** 刷新右侧大纲浮层（没有显示就跳过）。 */
export async function refreshOutline(): Promise<void> {
  const generation = ++outlineGeneration
  if (!outlinePanel.visible) return
  const tab = tid()
  try {
    const items = await invoke<OutlineItem[]>('outline_document', { tab })
    if (tab !== tid() || generation !== outlineGeneration || !outlinePanel.visible) return
    outlinePanel.setItems(items)
    outlinePanel.setCurrent(
      editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? 0),
    )
  } catch {
    /* 大纲失败不影响编辑 */
  }
}

const compactOutline = matchMedia('(max-width: 900px)')
export function syncOutlineVisibility() {
  const visible = configState.prefs.showOutline && !compactOutline.matches
  outlinePanel.setOpen(visible)
  const button = document.querySelector<HTMLButtonElement>('#icon-outline')
  button?.setAttribute('aria-pressed', String(visible))
  if (button) {
    const label = compactOutline.matches ? '快速跳转' : '大纲'
    button.setAttribute('aria-label', label)
    button.title = label + ' (' + shortcutLabel(navigationKeys.outline) + ')'
  }
}
compactOutline.addEventListener('change', () => {
  syncOutlineVisibility()
  void refreshOutline()
})

export function setOutline(open: boolean): void {
  if (configState.prefs.showOutline === open) return
  configState.prefs.showOutline = open
  savePrefs()
  applyPrefs()
}

export function toggleOutline(): void {
  if (compactOutline.matches) {
    void openNavigator()
    return
  }
  setOutline(!configState.prefs.showOutline)
}
