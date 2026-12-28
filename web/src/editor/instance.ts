import { docState } from '../documents/session'
import { Proxy } from '../proxy'
import { overlay, srcMode } from '../app/dom'
import { configState } from '../settings/preferences'
import { editorState } from './session'
import { bindCandidateTiming } from './mac-candidate'

export let proxy: Proxy
export function installProxy(handlers: ConstructorParameters<typeof Proxy>[1]) {
  proxy = new Proxy(overlay, handlers)
  bindCandidateTiming(proxy.ta, () => proxy.ime.isComposing)
  bindCandidateTiming(srcMode, () => editorState.srcComposing)
  proxy.ta.addEventListener('focus', () => {
    editorState.splitLastSource = false
  })
  // WebKit 从后台恢复时可能只保留 DOM 焦点。仅恢复离开前正在编辑的同一段，
  // 不打断组字，也不从查找框、菜单或其他标签抢焦点。
  let restoreBlock: { block: number; tab: string } | undefined
  window.addEventListener('blur', () => {
    restoreBlock = document.activeElement === proxy.ta ? { block: editorState.activeBlock, tab: docState.curId } : undefined
  })
  window.addEventListener('focus', () => {
    const block = restoreBlock
    restoreBlock = undefined
    if (block === undefined || block.tab !== docState.curId || block.block !== editorState.activeBlock || proxy.ime.isComposing) return
    if (document.activeElement === document.body && !document.querySelector('dialog[open], .modal-back')) {
      proxy.ta.focus({ preventScroll: true })
    }
  })
  proxy.ta.spellcheck = false
  srcMode.spellcheck = configState.prefs.spellcheck
}
