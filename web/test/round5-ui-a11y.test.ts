import { uiSource, functionSource, styles, modules } from './sources.ts'
// 第五轮审查 · 前端 UI / 样式 / 可访问性回归守卫。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { UploadQueue, type FetchLike } from '../src/s3.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('../index.html')
const ui = uiSource()
const css = styles()
const s3 = read('../src/s3.ts')

function between(src: string, a: string, b: string): string {
  const i = src.indexOf(a)
  assert.ok(i >= 0, `missing ${a}`)
  const j = src.indexOf(b, i + a.length)
  assert.ok(j > i, `missing ${b}`)
  return src.slice(i, j)
}

// 1. 设置页「打开回收站」走 abandon：释放 #app.inert 并归还焦点
const trashOpen = between(ui, "openTrash.textContent = '打开回收站…'", "section.appendChild(rowEl('回收站'")
assert.match(ui, /rowEl\('回收站', hintEl\('[^']*文件和草稿'\), openTrash\)/)
assert.ok(/abandon\(\)/.test(trashOpen) && /h\.onOpenTrash\(\)/.test(trashOpen), 'trash entry must abandon settings (release inert)')

// 2. 打印分页选择器使用真实类名
const printCss = between(css, "html[data-printing='1'] #print-root pre,", 'html[data-printing=\'1\'] #print-root h1,')
for (const cls of ['.markdown-alert', '.md-math-display', '.md-mermaid']) {
  assert.ok(printCss.includes(cls), `print break-inside selector missing ${cls}`)
}
for (const dead of ['md-alert', 'md-math-block', 'md-diagram']) {
  assert.equal(new RegExp(`\\.${dead}\\b`).test(css), false, `dead print class remains: .${dead}`)
}

// 3. 弹窗居中，顶部避开 macOS 标题栏，关闭按钮完整可见。
const dialog = between(css, '.settings-page {', '}')
const macHead = between(css, '.settings-page-head {', '}')
assert.match(dialog, /margin:\s*auto/)
assert.match(dialog, /height:.*100vh - 88px/)
assert.ok(/min-height:\s*64px/.test(macHead) && /padding:\s*10px 20px/.test(macHead), 'modal header must fit its controls')

// 4. 标签重绘后把当前标签滚进可视区
const tabsFn = functionSource('ui/tabs', 'renderTabs')
assert.ok(/scrollIntoView\(\{\s*inline:\s*'nearest'/.test(tabsFn), 'renderTabs must scroll current tab into view')

// 5. 设置/阅读排版控件 accessible name 与 aria-pressed
const rowFn = functionSource('settings/controls', 'rowEl')
assert.ok(/settings-row-label-/.test(rowFn) && /aria-labelledby/.test(rowFn), 'rowEl must bind labels via aria-labelledby')
const switchFn = functionSource('settings/controls', 'switchEl')
assert.ok(/aria-label/.test(switchFn) && /label: string/.test(switchFn), 'switchEl must take a label and set aria-label')
const readingPaint = between(ui, 'function paintReading(): void {', 'readBox.append(')
assert.ok(/aria-pressed/.test(readingPaint), 'settings reading font buttons need aria-pressed')
const popoverPaint = between(ui, 'function paint(): void {\n    docked = h.isDocked()', 'widthSel.value = String(reading.colWidth)')
assert.ok(/aria-pressed/.test(popoverPaint), 'reading popover font buttons need aria-pressed')
for (const label of ['版心宽度', '全局默认字体', '当前文稿字体', '行距', '段间距']) {
  assert.ok(ui.includes(`setAttribute('aria-label', '${label}')`), `settings reading select missing aria-label: ${label}`)
}

// 6. 自绘弹层 dialog 语义 / 初始焦点 / Esc 最上层 / 归还焦点 / 设置页 Tab 圈禁让路
const modal = functionSource('ui/modal', 'openModal')
assert.ok(/role',\s*'dialog'/.test(modal) && /aria-modal/.test(modal) && /focus\(/.test(modal), 'modal helper needs dialog semantics + focus')
assert.ok(/Escape/.test(modal) && /stopPropagation/.test(modal) && /, true\)/.test(modal), 'modal Esc must close topmost in capture phase')
assert.ok(/modalStack/.test(modal), 'modal stack required for topmost Esc')
const settingsTrap = functionSource('settings/page', 'createSettingsPage')
assert.ok(/modalStack\.length/.test(settingsTrap), 'settings Tab trap must yield when an upper modal is open')
for (const fn of ['askText', 'askInApp']) {
  const body = functionSource('ui/dialogs', fn)
  assert.ok(/openModal\(/.test(body), `${fn} must use modal helper`)
}
assert.ok(/openModal\(el, hide\)/.test(functionSource('export/panel', 'createExportPanel')), 'export panel must use modal helper')

// 7. 上传队列：成功项移出、失败项保留可重试、面板中文状态 + 关闭按钮
const uploadPanel = modules('sync/upload-panel')
assert.ok(/关闭上传队列/.test(uploadPanel) && /排队中/.test(uploadPanel) && /上传中…/.test(uploadPanel), 'upload panel close + zh states')
assert.ok(/onRetry/.test(uploadPanel) && /上传队列/.test(uploadPanel), 'upload panel retry hook')
assert.ok(/this\.tasks = this\.tasks\.filter/.test(s3), 'done tasks must leave queue')
assert.ok(/retry\(id: string\)/.test(s3), 'queue must expose retry for failed tasks')

// 8. 非预设设置值回显，不静默改回首项
const showFn = between(ui, 'show(s: Settings, category?: string): void {', 'close(): void {')
assert.ok(/syncReadingSelect\(autosave/.test(showFn) && /syncReadingSelect\(historyLimit/.test(showFn) && /syncReadingSelect\(historyDays/.test(showFn), 'non-preset settings must round-trip')

// 9. 键盘与语义：右键菜单项、搜索行、书架焦点环、欢迎页按钮角色
const ctxFn = functionSource('ui/context-menu', 'createContextMenu')
assert.ok(/role', 'menuitem'/.test(ctxFn) && /ArrowDown/.test(ctxFn) && /createElement\('button'\)/.test(ctxFn), 'context menu needs menuitem buttons + arrows')
const searchRows = between(ui, 'setResults(items:', 'setCurrent,')
assert.ok(/createElement\('button'\)/.test(searchRows) && /'panel-row'/.test(searchRows), 'search result rows must be buttons')
assert.equal(/#lib-tree:focus\s*\{\s*outline:\s*none/.test(css), false, 'lib-tree focus outline must not be suppressed')
assert.equal(/role="listitem"/.test(html), false, 'welcome buttons must not be listitem')
assert.equal(/welcome-actions[^>]*role="list"/.test(html), false, 'welcome actions list role removed with listitem')

// 10. hidden 属性优先于 .docked 的 display:flex
assert.ok(/\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/.test(css), '[hidden] must stay !important')
const docked = between(css, '#reading-popover.docked {', '}')
assert.equal(/!important/.test(docked), false, '.docked must not override hidden with !important')

// S3 UploadQueue 行为：成功移出、失败保留、重试成功
const cfg = { endpoint: 'https://api.example/presign', bucket: 'b', region: 'r', public_base: 'https://cdn.example' }
let failPost = false
const fake: FetchLike = async (_input, init) => {
  const method = init?.method ?? 'GET'
  if (method === 'POST') {
    if (failPost) return { ok: false, status: 500, json: async () => ({}) }
    return {
      ok: true,
      status: 200,
      json: async () => ({ upload_url: 'https://s3.example/put', public_url: 'https://cdn.example/a.png' }),
    }
  }
  return { ok: true, status: 200, json: async () => ({}) }
}
{
  const snapshots: number[] = []
  const q = new UploadQueue(cfg, (tasks) => snapshots.push(tasks.length), fake)
  const url = await q.enqueue('ok.png', new Uint8Array([1]), 'image/png')
  assert.equal(url, 'https://cdn.example/a.png')
  assert.equal(q.snapshot().length, 0, 'done task must be removed')
  assert.equal(snapshots.at(-1), 0, 'last emit is empty queue (panel hides)')
}
{
  failPost = true
  const q = new UploadQueue(cfg, () => {}, fake)
  await assert.rejects(() => q.enqueue('bad.png', new Uint8Array([2]), 'image/png'))
  const failed = q.snapshot()
  assert.equal(failed.length, 1, 'failed task stays in queue')
  assert.equal(failed[0]!.state, 'error')
  failPost = false
  const url = await q.retry(failed[0]!.id)
  assert.equal(url, 'https://cdn.example/a.png')
  assert.equal(q.snapshot().length, 0, 'retried task removed after success')
}

console.log('round5-ui-a11y ok')
