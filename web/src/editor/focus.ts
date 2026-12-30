import { selection, editorState } from './session'
import { proxy } from './instance'
import { isTextEntryTarget, spanOrdered } from '../editor-context'
import { srcMode } from '../app/dom'
import { settingsPanel } from '../settings/controller'
import { presentView, mindmapView } from '../library/sidebar'
import { readOnly } from './modes'

/** 查找框、设置框：编辑快捷键不要抢走。代理框和源码框不算。 */
/** 当前焦点是否在应用内文本控件（不是正文代理框/源码框）。 */
export function textEntryFocused(): boolean {
  return isTextEntryTarget(document.activeElement, [proxy.ta, srcMode])
}

/** 是否有模态层（三选一对话框、应用内 ask、设置页、演示/导图）挡在正文前。 */
export function modalLayerOpen(): boolean {
  return (
    !!document.querySelector('.modal-back, .writing-preview[open], .sync-review[open]') ||
    settingsPanel.visible ||
    presentView.visible ||
    mindmapView.visible
  )
}

export function focusInForeignField(): boolean {
  const ae = document.activeElement as HTMLElement | null
  if (!ae || ae === proxy.ta || ae === srcMode) return false
  const tag = ae.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return ae.isContentEditable
}

export function editorFocused(): boolean {
  if (readOnly || focusInForeignField()) return false
  const ae = document.activeElement
  if (ae === proxy.ta || ae === srcMode) return true
  return editorState.viewMode !== 'source'
}

export function editingSource(): boolean {
  if (editorState.viewMode === 'source') return true
  return editorState.viewMode === 'split' && document.activeElement === srcMode
}

export function hasEditorSelection(): boolean {
  if (document.activeElement === srcMode) {
    if (srcMode.pages?.active) {
      const r = srcMode.pages.selection()
      return r.start !== r.end
    }
    return (srcMode.selectionStart ?? 0) !== (srcMode.selectionEnd ?? 0)
  }
  const ord = spanOrdered(selection.spanSel)
  if (ord && !(ord.b0 === ord.b1 && ord.r0 === ord.r1)) return true
  if (editorState.wholeDoc) return true
  if (proxy.ta.value === '\u200b') return false
  const a = proxy.ta.selectionStart ?? 0
  return a !== (proxy.ta.selectionEnd ?? a)
}
