import type { InlineCommand } from '../inline-format'

export const INLINE_ITEMS: { cmd: InlineCommand; label: string; accel?: string }[] = [
  { cmd: 'bold', label: '加粗', accel: 'CmdOrCtrl+B' },
  { cmd: 'italic', label: '斜体', accel: 'CmdOrCtrl+I' },
  { cmd: 'inline-code', label: '行内代码', accel: 'CmdOrCtrl+Shift+`' },
  { cmd: 'strike', label: '删除线', accel: 'CmdOrCtrl+Shift+X' },
  { cmd: 'highlight', label: '高亮', accel: 'CmdOrCtrl+Shift+H' },
  { cmd: 'link', label: '链接', accel: 'CmdOrCtrl+K' },
  { cmd: 'clear-format', label: '清除格式', accel: 'CmdOrCtrl+\\' },
]
