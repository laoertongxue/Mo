import { appSource, functionSource, styles, modules } from './sources.ts'
// 2026-12-18 深挖热修批次的接线守卫（行为测试见 inline-format/list-enter/block-move/browser）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = appSource()
const css = styles()
const virtual = read('../src/virtual.ts')

function between(src: string, a: string, b: string): string {
  const i = src.indexOf(a)
  assert.ok(i >= 0, `missing ${a}`)
  const j = src.indexOf(b, i)
  assert.ok(j > i, `missing ${b}`)
  return src.slice(i, j)
}

// 空文档/删空全文：applyEdit 必须回到整篇空编辑态（否则下一键在 commitInput 找不到块被丢弃）
const applyEdit = functionSource('editor/patch', 'applyEdit')
assert.ok(/out\.block_count === 0/.test(applyEdit) && /beginEmptyEdit\(\)/.test(applyEdit), 'applyEdit must enter empty-doc state when block_count=0')
assert.ok(/out\.block_count === 0/.test(applyEdit.slice(0, applyEdit.indexOf("if (origin !== docState.curId)"))) === false, 'sanity')
// 源码切换回 WYSIWYG：leaveSourceOnlyState 必须重新激活块或进入空态
const leave = functionSource('editor/source', 'leaveSourceOnlyState')
assert.ok(/activateBlock\(/.test(leave) && /beginEmptyEdit\(\)/.test(leave), 'leaveSourceOnlyState must activate block/empty state')
// 分栏：WYSIWYG 编辑后必须同步 srcRaw/srcNorm/srcMode.value
const commitInput = functionSource('editor/typing', 'commitInput')
assert.ok(/srcModeOn/.test(commitInput) && /srcMode\.value = sourceState\.srcNorm/.test(commitInput) && /t\.fullRaw =/.test(commitInput), 'commitInput must keep source pane in sync in split view')
// 新标签必须在重建滚动范围后、首轮挂载前恢复阅读锚点。提前设置 scrollTop 会被旧文档高度截断。
const goto = functionSource('documents/tabs', 'gotoTab')
assert.match(goto, /v\.setBlocks\(target\.blocks, !switched, switched \? position/)
const activate = functionSource('editor/activation', 'activateBlock')
assert.ok(/scrollToBlock\(index\)/.test(activate), 'activateBlock must scroll target into view when unmounted')
// 欢迎页/空态 focus 下一帧重试（reduced-motion 下 visibility 过渡会让同 tick focus 被拒）
const beginEmpty = functionSource('editor/typing', 'beginEmptyEdit')
assert.ok(/requestAnimationFrame\(\(\) => \{\s*if \(editorState\.wholeDoc && !proxy\.ime\.isComposing\) proxy\.ta\.focus/.test(beginEmpty), 'beginEmptyEdit needs rAF focus retry')
// 源码窗 IME 守卫：组字中不提交，compositionend 提交最终值
const srcInput = between(main, 'new ImeGuard(srcMode,', "srcMode.addEventListener('keydown'")
assert.match(srcInput, /editorState\.srcComposing = active/)
assert.match(srcInput, /queueSourceCommit\(value, pasted && reason === 'input' \? 'paste' : reason\)/)
// 跨块选区残留：span 输入/粘贴/undo/命令时必须清理或整段替换
const onInput = between(main, 'onInput: (value, sel, reason) => {', 'onKey: (e) => onKey(e)')
assert.ok(/if \(selection\.spanSel\) clearSpan\(\)/.test(onInput))
const pasteHandler = between(main, "document.addEventListener('paste', (e) => {", "document.addEventListener('drop'")
assert.ok(/if \(selection\.spanSel\) \{\s*e\.preventDefault\(\)\s*void replaceSpan\(data\.getData\('text\/plain'\)\)/.test(pasteHandler), 'plain paste must replace span')
const doUndo = functionSource('editor/history', 'doUndo')
const doRedo = functionSource('editor/history', 'doRedo')
assert.ok(/async function doUndo\(\) \{\s*clearSpan\(\)/.test(doUndo) && /async function doRedo\(\) \{\s*clearSpan\(\)/.test(doRedo), 'undo/redo must clear span')
const runInlineBody = functionSource('editor/formatting', 'runInline')
const runInlineSpanBody = functionSource('editor/formatting', 'runInlineSpan')
const blockCmd = functionSource('editor/paragraphs', 'runBlockCommand')
// 尺寸弹窗取消时不应清空选区。校验执行次序，避免依赖声明到 clearSpan 之间的字符数。
const clearAt = blockCmd.indexOf('clearSpan()')
assert.ok(blockCmd.indexOf('await chooseTableSize()') >= 0 &&
  blockCmd.indexOf('await chooseTableSize()') < clearAt && clearAt < blockCmd.indexOf('enqueueTabEdit('),
  'clear selection only after accepting the table dialog and before applying any block edit')
assert.ok(/const ord = spanOrdered\(selection\.spanSel\)\s+clearSpan\(\)/.test(runInlineBody), 'inline formatting must capture span before clearing it')
// 补全菜单 Enter 必须先于拆段处理
const onKey = functionSource('editor/keyboard', 'onKey')
assert.ok(onKey.indexOf('handleSlashKey(e)') < onKey.indexOf('handleEnter(e.shiftKey)') && onKey.indexOf('handleWikilinkKey(e)') < onKey.indexOf('handleEnter(e.shiftKey)'), 'slash/wikilink key handling must precede Enter split')
// 表格内 Enter：插 <br>，不再让默认换行破坏表格
const handleEnter = functionSource('editor/keyboard', 'handleEnter')
assert.ok(/if \(applyTableEnter\(\)\) return true/.test(handleEnter), 'handleEnter must call applyTableEnter')
const tableEnter = functionSource('editor/keyboard', 'applyTableEnter')
assert.ok(/<br>/.test(tableEnter) && /tableDataIndex\(/.test(tableEnter), 'table Enter must insert <br> inside cell')
// 普通段落边界 Backspace/Delete 合并；仅段落，不猜结构块
assert.ok(/e\.key === 'Backspace' && tryBlockMerge\(-1\)/.test(onKey) && /e\.key === 'Delete' && tryBlockMerge\(1\)/.test(onKey), 'block boundary merge wiring missing')
const merge = functionSource('editor/keyboard', 'tryBlockMerge')
assert.ok(/KIND\.PARAGRAPH/.test(merge) && /invoke<EditOut>\('edit'/.test(merge), 'merge must be paragraph-only single edit')
// 代码/HTML/公式块块命令与行内格式保护
assert.ok(/curKind === KIND\.CODE \|\| curKind === KIND\.HTML/.test(blockCmd) && /公式块里不能改块类型/.test(blockCmd), 'block command code/html/formula guard')
assert.ok(/inlineKind === KIND\.CODE \|\| inlineKind === KIND\.HTML/.test(runInlineBody) && /公式块里不能加行内格式/.test(runInlineBody), 'inline format guard')
assert.ok(runInlineBody.includes('if (!typing && editTail.has(tab)) await editTail.get(tab)') && runInlineBody.includes('typing ? proxy.ta.value : editorState.activeRaw'), 'formatting uses live queued input or drains the other command first')
assert.ok(/跨块格式只支持普通段落/.test(runInlineSpanBody), 'cross-block inline format must reject structural blocks')
// 拖动重排：一次 edit 计划；不再两次 edit（undo 重复/丢块）
const move = functionSource('editor/blocks', 'moveBlock')
assert.ok(/planBlockMove\(/.test(move) && (move.match(/invoke<EditOut>\('edit'/g) || []).length === 1, 'moveBlock must be single edit via planBlockMove')
// 导航滚动：ensureBlockVisible 而非吸顶 scrollToBlock
assert.ok(/async ensureBlockVisible\(/.test(virtual), 'Virtualizer.ensureBlockVisible missing')
assert.ok(/await editorState\.v\.ensureBlockVisible\(index\)/.test(functionSource('editor/navigation', 'moveToBlock')) && /await editorState\.v\.ensureBlockVisible\(index\)/.test(functionSource('editor/navigation', 'crossHorizontal')), 'arrow navigation must use ensureBlockVisible')
// 任务列表：不得在 ul 层用 :has(任务) 清圆点/padding（混合列表普通项会丢圆点）
assert.equal(/#content\s+ul:has\([^)]*input\[type='checkbox'\]/.test(css), false, 'no ul-level task bullet removal')
assert.ok(/#content\s+li:has\(> input\[type='checkbox'\]\)\s*\{[^}]*list-style:\s*none/.test(css), 'task li removes own bullet')
// 列表 Enter 模板不再写死 '.' 序号
const listEnter = read('../src/list-enter.ts')
assert.ok(/\\d\+\[\.\)\]/.test(listEnter), 'ordered list Enter must accept 1) as well as 1.')

console.log('wysiwyg-hotfix ok')

// 回归：整篇重建（out.full）后当前标签的 t.blocks/t.u16 必须换成新数组/归零。
// 否则切走再切回用旧块表：长文 Enter 后 meta 321 vs 源 322 块，下一键按旧 u16_start 写错位。
const applyEditFull = between(main, 'const deferDom = proxy.ime.isComposing', '} else {\n    // 块表与索引平移')
assert.ok(/t\.blocks = out\.meta/.test(applyEditFull) && /t\.u16 = \{ from: 0, bias: 0 \}/.test(applyEditFull), 'full applyEdit must update current tab block table/u16')
assert.ok(applyEditFull.indexOf('t.blocks = out.meta') < applyEditFull.indexOf('v.setBlocks(out.meta, true)'), 'update tab table before/with setBlocks')
console.log('tab-full ok')


// 源码模式 ⌘A/菜单全选：必须原生选 srcMode 文本，不能抢成 WYSIWYG wholeDoc 选择
{
  const aBranch = main.slice(main.indexOf("if (k === 'a' && !e.shiftKey) {"), main.indexOf("if (k === 'c' && e.shiftKey"))
  assert.ok(/document\.activeElement === srcMode\) return/.test(aBranch), 'Cmd+A in source mode must fall through to native textarea select')
  const runCmd = main.slice(main.indexOf('const runCmd = (cmd: string | undefined): void => {'), main.indexOf('const runCmd = (cmd: string | undefined): void => {') + 700)
  assert.ok(/cmd === 'select-all' && document\.activeElement === srcMode/.test(runCmd) && /srcMode\.select\(\)/.test(runCmd), 'native menu select-all must select source textarea')
  console.log('source-selectall ok')
}


// 专注模式：activeBlock 不在视口（全选清空后撤销恢复长文）时必须回退视口块，不能整篇 0.3 透明
{
  const fm = functionSource('editor/modes', 'applyFocusMark')
  assert.ok(/want >= 0 && !editorState\.v\?\.nodeAt\(want\)\) want = -1/.test(fm), 'applyFocusMark must fall back when active block not mounted')
  const mount = between(main, '    (el, i) => {', '      // 前端渲染的重元素')
  assert.ok(/!editorState\.v\?\.nodeAt\(want\)\) want = editorState\.v\?\.viewportBlock/.test(mount), 'onMount focus must fall back to viewport block')
  console.log('focus-fallback ok')
}


// 全选删除后撤销恢复长文：caret 在文首而 scroll 在文末时必须滚回 caret 块，不能屏幕外打字
{
  const ae = functionSource('editor/patch', 'applyEdit').replace(/\s+/g,' ')
  assert.ok(/!deferDom && !keepCaret && editorState\.activeBlock >= 0 && editorState\.activeBlock < editorState\.v\.metaCount\(\) && !editorState\.v\.nodeAt\(editorState\.activeBlock\)/.test(ae), 'any edit must detect offscreen caret block')
  assert.ok(/v\.scrollToBlock\(idx\)\.then/.test(ae) && /applyFocusMark\(\)/.test(ae.slice(ae.indexOf('v.scrollToBlock(idx)'))), 'full rebuild must scroll caret block into view and refresh focus')
  console.log('full-scroll-caret ok')
}

// ---- 第二轮深挖输入/全选/IME/HTML 光标回归守卫 ----
{
  const caretTs = read('../src/caret.ts')
  const select = functionSource('editor/select-all', 'selectAll')
  assert.ok(/proxy\.ta\.focus\(\{ preventScroll: true \}\)/.test(select), 'Cmd+A must focus proxy so typing/Backspace work from unfocused startup')
  assert.ok(/if \(proxy\.ime\.isComposing\) return/.test(select), 'selectAll must ignore IME composing')
  const onKeyFn = between(main, 'function onKey(e: KeyboardEvent): boolean {', 'if (mod && !e.altKey && e.key.toLowerCase() === \'c\')')
  assert.ok(/if \(proxy\.ime\.isComposing\) return false/.test(onKeyFn), 'IME composing keys must not run editor shortcuts')
  assert.ok(/e\.key === 'Tab'/.test(onKeyFn) && /e\.key === 'Home'/.test(onKeyFn) && /e\.key === 'PageDown'/.test(onKeyFn), 'whole-selection Tab/Home/End/PageUp/PageDown must exit selection')
  const focusin = between(main, "document.addEventListener('focusin'", 'scroller.addEventListener(')
  assert.ok(/document\.addEventListener\('focusin'/.test(focusin) && /if \(!editorState\.wholeDoc\) return/.test(focusin), 'focus leaving editor must clear whole-selection state')
  const docKey = modules('app/shortcuts')
  assert.ok(/if \(proxy\.ime\.isComposing\) return/.test(docKey), 'document shortcuts must not run during IME composing')
  const syncProxy = functionSource('editor/composition', 'syncProxyFont')
  assert.ok(/fallbackCaretElement\(blk, off\)/.test(syncProxy), 'syncProxyFont must fall back to empty/atom block element font')
  const act = functionSource('editor/activation', 'hitOffset')
  assert.ok(functionSource('editor/activation', 'activateAt').includes('hitOffset('))
  assert.ok(/pointToSource\(blk, src, x, y\) \?\? visualStartOffset\(src, kind\)/.test(act), 'activateAt must fall back to visible start, never raw 0')
  const blockCmdBody = functionSource('editor/paragraphs', 'runBlockCommand')
  assert.ok(/if \(nextText === target\.lines\.join\('\\n'\)\)/.test(blockCmdBody), 'Ctrl+0 on already-body paragraph must not create no-op undo frame')
  const caretRectFn = caretTs.slice(caretTs.indexOf('export function caretRect('))
  const fallbackRectFn = between(caretTs, 'function fallbackCaretRect(', 'function deepest(')
  assert.ok(/fallbackCaretElement/.test(fallbackRectFn) && /return fallbackCaretRect\(root, offset\)/.test(caretRectFn), 'caretRect must fall back for no-visible-text blocks/atoms')
  const domOffsetFn = between(caretTs, 'function domOffsetToNode', 'function nodeToDomOffset')
  assert.ok(/i === nodes\.length - 1 && domOff === end/.test(domOffsetFn), 'DOM boundary offsets should belong to next text node (proxy font at inline boundary)')
  console.log('input-round2 ok')
}


// 第三轮：原生 <details> toggle 不冒泡 → 捕获监听 remeasure 当前块，否则展开正文被下一块盖住
// 第四轮：toggle 把 open 写回块源码（mutateBlock 正常 edit 队列）；memo 只作只读/写回在途兜底，写回成功后删除。
{
  const tg = between(main, "content.addEventListener(\n    'toggle'", "wireBlockControls()")
  assert.ok(/el\.tagName !== 'DETAILS'/.test(tg) && /closest\('\.blk'\)/.test(tg) && /v\?\.remeasure\(idx\)/.test(tg), 'details toggle must remeasure its block')
  assert.ok(/true,\s*\n\s*\)/.test(tg), 'toggle listener must use capture (toggle does not bubble)')
  assert.ok(/rememberDetailsOpen\(blk, d\)/.test(tg), 'toggle must remember runtime open state')
  assert.ok(/if \(!readOnly\) writeDetailsOpen\(blk, d, idx\)/.test(tg), 'user toggle must write open back to source unless read-only')
  const w = functionSource('editor/details', 'writeDetailsOpen')
  assert.ok(/mutateBlock\(/.test(w) && /setDetailsOpenInSource\(src, ord, want\)/.test(w) && /detailsCaretAfter\(src, next, ord, editorState\.caretRaw\)/.test(w), 'details writeback must go through mutateBlock/setDetailsOpenInSource and preserve caret')
  assert.ok(/detailsOpenMemo\.delete\(key\)/.test(w) && /detailsPending/.test(w), 'memo must be dropped after successful writeback (source becomes authority)')
  const restore = functionSource('editor/details', 'restoreDetailsOpen')
  assert.ok(/detailsProgrammatic\.set\(d, want\)/.test(restore), 'programmatic restore must mark details so its toggle event is not written back')
  assert.ok(/detailsProgrammatic\.get\(d\)/.test(tg) && /if \(d\.open === prog\) return/.test(tg), 'toggle listener must skip programmatic restores (but not synthetic .click())')
  assert.ok(!/isTrusted/.test(tg), 'must not gate on isTrusted: synthetic .click() should also write source')
  const mount = between(main, '(el, i) => {', '// 专注模式：重挂当下')
  assert.ok(/restoreDetailsOpen\(el, i\)/.test(mount) && /detailsOpenMemo/.test(main), 'onMount must restore details open state before remeasure')
  const src = read('../src/details-source.ts')
  assert.ok(/export function scanDetailsTags\(/.test(src) && /export function setDetailsOpenInSource\(/.test(src) && /export function detailsCaretAfter\(/.test(src), 'details source helpers exist')
  console.log('details-toggle ok')
}
