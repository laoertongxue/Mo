import { Proxy } from '../proxy'
import { overlay, srcMode } from '../app/dom'
import { configState } from '../settings/preferences'
import { editorState } from './session'

export let proxy: Proxy
export function installProxy(handlers: ConstructorParameters<typeof Proxy>[1]) {
  proxy = new Proxy(overlay, handlers)
  proxy.ta.addEventListener('focus', () => {
    editorState.splitLastSource = false
  })
  proxy.ta.spellcheck = false
  srcMode.spellcheck = configState.prefs.spellcheck
}
