import { appSource, settingsSource, functionSource } from './sources.ts'
// P2-29 ~ P2-35、P2-01 前端收尾的守卫（DOM 绑定逻辑，抽纯函数不划算）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = appSource()
const lib = read('../src/library.ts')

// P2-31：筛文件仅匹配标题/相对路径；有零结果提示；不静默截断 40
const match = lib.slice(lib.indexOf('match(q: string)'), lib.indexOf('match(q: string)') + 700)
assert.ok(/relPath\(n\.path\)/.test(match), 'match should use relative path')
assert.equal(/n\.path\.toLowerCase\(\)\.includes/.test(match), false, 'must not match absolute path')
assert.equal(/\.slice\(0,\s*40\)/.test(match), false, 'must not silently truncate at 40')
const paintFileFilter = main.slice(main.indexOf('const paintFileFilter = () => {'), main.indexOf("input.addEventListener('input', paintFileFilter)"))
assert.ok(/没有匹配的文件/.test(paintFileFilter), 'file filter needs empty-state')
assert.ok(/relPathOf\(/.test(paintFileFilter), 'file filter should show relative path')

// P2-32：库内正文查找有面板状态、空态按钮、try/catch、清旧结果
const searchPanel = main.slice(main.indexOf("el.id = 'sidebar-search'"), main.indexOf('const paintFileFilter = () => {'))
const vault = functionSource('library/search', 'searchVault')
assert.ok(/vault-status/.test(searchPanel), 'vault search needs status element')
assert.ok(/选择笔记库文件夹/.test(vault) && /pickNotesRoot\(\)/.test(vault), 'no-vault state should offer picker')
assert.ok(/try\s*\{/.test(vault) && /catch/.test(vault), 'vault search needs try/catch')
assert.ok(/host\?\.replaceChildren\(\)/.test(vault), 'vault search must clear old hits')

// P2-33：反链刷新有代次/目标校验，选库/重命名/删除后刷新
const backlinks = main.slice(main.indexOf('let backlinksGen = 0'), main.indexOf('async function jumpToDocLine'))
assert.ok(/let backlinksGen = 0/.test(backlinks) && /gen !== backlinksGen/.test(backlinks), 'backlinks generation guard')
const rename = functionSource('documents/files', 'renameCurrentDoc')
assert.ok(/refreshBacklinks\(\)/.test(rename), 'rename should refresh backlinks')

// P2-34：#shelf-new 在有笔记库时走库内新建；死回调已移除
const shelfNew = main.slice(main.indexOf("document.querySelector('#shelf-new')"), main.indexOf("document.querySelector('#shelf-new')") + 260)
assert.ok(/settings\.notes_root/.test(shelfNew) && /createLibraryNote\(\)/.test(shelfNew), '#shelf-new should create library note')
assert.equal(/onCreate:/.test(main) && /onToggleStar:/.test(main) && /onTags:/.test(main), false, 'dead library handlers should be removed')
assert.equal(/onCreate|onToggleStar|onTags/.test(lib), false, 'dead handlers in library types/code')

// P2-35：关掉最后一个标签回到欢迎页；仅主动新建才 hidden
const close = functionSource('documents/tabs', 'closeTab')
assert.ok(/newDoc\(false\)/.test(close) && /welcomeDismissed = false/.test(close) && /updateWelcome\(\)/.test(close), 'closing last tab must return to welcome')
assert.ok(/async function newDoc\(forceHideWelcome = true\)/.test(main), 'newDoc needs forceHideWelcome flag')

// P2-29：选库后书架始终显示库；库外/无库 updateNote 失败要有提示，不静默
const shelfRefresh = functionSource('library/notes', 'refreshLibrary')
assert.ok(/const folder = vault \|\| \(p \? p\.slice\(0, p\.lastIndexOf\('\/'\)\) : ''\)/.test(shelfRefresh), 'vault must always be shelf root when configured')
const updateNote = functionSource('library/notes', 'updateNote')
assert.ok(/try\s*\{/.test(updateNote) && /catch/.test(updateNote) && /reportFailure/.test(updateNote), 'updateNote must surface failures')

// P2-30：切根重置 filter/collapsed；零匹配有空态
const setRoot = lib.slice(lib.indexOf('setRoot(path: string'), lib.indexOf('focusActive()'))
assert.ok(/filter = \{ kind: 'all' \}/.test(setRoot) && /collapsed\.clear\(\)/.test(setRoot), 'root change must reset filter/collapse')
const paintLibrary = lib.slice(lib.indexOf('const paint = () => {'), lib.indexOf('const setFilter = '))
assert.ok(/没有无标签的笔记|还没有星标笔记|这个标签下还没有笔记/.test(paintLibrary), 'zero-match empty states missing')

// P2-01 前端：重命名删除旧路径草稿键
assert.ok(/delete_draft/.test(rename) && /draftKeyForPath\(oldPath\)/.test(rename), 'rename should delete old path draft key')

// P2-11：多文件打开/拖放：新标签不询问旧稿；扩展名齐全；队列全部打开
const openPathFn = functionSource('documents/files', 'openPath')
assert.equal(/askSave/.test(openPathFn), false, 'opening new tab must not ask to save current dirty tab')
const drag = functionSource('app/desktop', 'listenDragDrop')
assert.ok(/\(md\|markdown\|mdown\|mkd\)/.test(drag) && /openPath\(p\)/.test(drag), 'drag should accept all md extensions and open all')
const reqs = functionSource('app/desktop', 'listenOpenRequests')
assert.ok(/take_pending_paths/.test(reqs) && /openManyPaths/.test(reqs), 'open-request should take all pending paths')
const startupFlow = main.slice(main.indexOf("const pending = await invoke<string[]>('take_pending_paths')"), main.indexOf('document.body.appendChild(settingsPanel.el)'))
assert.ok(/pending\.length > 1/.test(startupFlow) && /openManyPaths\(pending\.slice\(1\)\)/.test(startupFlow), 'startup should open remaining pending paths')

// P2-12：回收站文案不再称系统回收站
assert.equal(/移入系统回收站/.test(main), false, 'trash prompt still says system recycle bin')
const trash = functionSource('documents/history', 'trashCurrentFile')
assert.ok(/应用数据回收站/.test(trash), 'trash prompt should explain app data trash')

// P2-05 前端：设置页标签先 staged，完成才 apply；有校验错误不静默丢弃；列表读 meta/文件解析由 Rust 测试
const settingsUi = settingsSource()
assert.ok(/addTag\(/.test(settingsUi) && /removeTag\(/.test(settingsUi), 'settings tags should use validated helpers')
assert.ok(/docTagDirty/.test(settingsUi) && /h\.onSave\(collect\(\), general\.pendingTags\)/.test(settingsUi), 'tags should be staged until finish')
assert.equal(/onSetDocTags|onWriteFrontMatter/.test(settingsUi), false, 'tag edits must not apply immediately')
const saveSettings = functionSource('settings/controller', 'saveSettings')
assert.ok(/async function applyDocTags/.test(main) && /applyDocTags\(docTags\.path/.test(saveSettings), 'finish should apply staged tags once')
assert.ok(/settings-tag-error/.test(settingsUi), 'tag validation errors must be shown')
assert.equal(/onSetDocTags|onWriteFrontMatter/.test(main), false, 'removed immediate tag handlers')
// README 不再说「星标随文件」；标签 front matter 说明保留
const readme = read('../../README.md')
assert.ok(/标签.*front matter|front matter.*标签/.test(readme), 'README should explain tags/front matter')

// P2-07 前端：NoteScan 结构、截断/跳过提示、wiki 也取 notes
const noteScanType = main.slice(main.indexOf('type NoteScan = {'), main.indexOf('type NoteScan = {') + 200)
assert.ok(/notes: NoteCard\[\][^}]*truncated: boolean/.test(noteScanType), 'NoteScan type missing')
const scanUse = functionSource('library/notes', 'refreshLibrary')
assert.ok(/invoke<NoteScan>\('list_notes', \{ expectedRoot: root \}\)/.test(scanUse) && /invoke<NoteScan>\('list_folder_notes'/.test(scanUse), 'list commands must use NoteScan')
assert.ok(/scan\?\.notes|scan\.notes/.test(scanUse) && /\.truncated/.test(scanUse) && /\.skipped_dirs/.test(scanUse), 'frontend must read scan fields')
assert.ok(/library\.setNotice\(/.test(scanUse), 'library should show truncation/skip notice')
const wiki = functionSource('editor/completion', 'ensureWikiNotes')
assert.ok(/const scan = await invoke<NoteScan>\('list_notes', \{ expectedRoot: root \}\)/.test(wiki) && /scan\?\.notes \?\? \[\]/.test(wiki), 'wiki notes must unwrap scan.notes')

// P2-10 前端：semver 比较 + 下载后由用户决定打开，不自动启动
const checkUpdates = functionSource('app/updates', 'checkUpdates')
assert.ok(/compareSemver\(latest, cur\) <= 0/.test(checkUpdates), 'checkUpdates must use semver')
assert.ok(/更新已下载到/.test(checkUpdates) && /在文件夹中显示/.test(checkUpdates), 'download should prompt user instead of auto-open')

console.log('p2-flows ok')
