// WKWebView 可能还在处理上一个拼音字母，AppKit 就收到了选词键。
// 只回报焦点和这一键到达编辑区时的组字状态，不发送按键、拼音或文稿。
type CandidateSignal = 'focus' | 'blur' | 'marked' | 'plain'
type CandidateBridge = { postMessage(signal: CandidateSignal): void }

export function bindCandidateTiming(
  field: HTMLTextAreaElement,
  composing: () => boolean,
  bridge = (window as Window & {
    webkit?: { messageHandlers?: { moInput?: CandidateBridge } }
  }).webkit?.messageHandlers?.moInput,
) {
  if (!bridge) return
  field.addEventListener('focus', () => bridge.postMessage('focus'))
  field.addEventListener('blur', () => bridge.postMessage('blur'))
  if (field.ownerDocument.activeElement === field) bridge.postMessage('focus')
  field.addEventListener('keydown', e => {
    if (!e.isTrusted || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    if (/^Key[A-Z]$/.test(e.code)) bridge.postMessage(composing() ? 'marked' : 'plain')
  }, true)
}
