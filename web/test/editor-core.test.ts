import { appSource, functionSource } from './sources.ts'
// 第五轮前端编辑器核心 / 导出清洗的纯函数行为 + 接线守卫。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { visualStartOffset } from '../src/caret-entry.ts'
import { slidesFromDoc } from '../src/present.ts'
import { unsafeUrl } from '../src/export-html.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = appSource()

// ---- 脚注定义 / 引用式链接定义：进入块跳过定义标记 ----
assert.equal(visualStartOffset('[^f]: 脚注正文', 11), '[^f]: '.length)
assert.equal(visualStartOffset('  [^长]: 正文', 11), '  [^长]: '.length)
assert.equal(visualStartOffset('[ref]: https://e.com', 12), '[ref]: '.length)
assert.equal(visualStartOffset('普通段落', 11), 0)
const jumpFn = functionSource('editor/tasks', 'jumpToFootnote')
assert.ok(/visualStartOffset\(src, 11\)/.test(jumpFn), 'jumpToFootnote must land after footnote definition prefix')

// ---- 演示模式：setext 标题的 ===/--- 下划线不能留在正文 ----
{
  const text = '标题一\n===\n正文一\n\n标题二\n---\n正文二'
  const slides = slidesFromDoc(text, [
    { level: 1, text: '标题一', u16_start: 0, block: 0 },
    { level: 2, text: '标题二', u16_start: text.indexOf('标题二'), block: 1 },
  ])
  assert.equal(slides[0]!.body, '正文一')
  assert.equal(slides[1]!.body, '正文二')
  const atx = slidesFromDoc('# 标题\n\n正文', [{ level: 1, text: '标题', u16_start: 0, block: 0 }])
  assert.equal(atx[0]!.body, '正文')
}

// ---- 导出 URL 协议判定 ----
assert.equal(unsafeUrl('javascript:alert(1)'), true)
assert.equal(unsafeUrl(' \n java\tscript:alert(1)'), true)
assert.equal(unsafeUrl('vbscript:msgbox(1)'), true)
assert.equal(unsafeUrl('data:text/html,<script>alert(1)</script>'), true)
assert.equal(unsafeUrl('data:image/png;base64,AAAA', false), true, 'data: only allowed for image src')
assert.equal(unsafeUrl('data:image/png;base64,AAAA', true), false)
assert.equal(unsafeUrl('data:image/svg+xml;base64,AAAA', true), false)
assert.equal(unsafeUrl('https://example.com/a'), false)
assert.equal(unsafeUrl('#fn-1'), false)

// ---- 导出清洗接线 ----
const exportHtmlTs = read('../src/export-html.ts')
assert.ok(/sanitizeHtmlTree\(clone\)/.test(exportHtmlTs), 'stageDocumentHtml must sanitize export clone')
assert.ok(/export function sanitizeHtmlTree/.test(exportHtmlTs) && /export function sanitizeHtmlDocument/.test(exportHtmlTs))
assert.ok(/<html lang="zh-CN" data-printing="1">/.test(exportHtmlTs), 'exported html must carry data-printing')
assert.ok(/dataset\.printing = '1'/.test(exportHtmlTs), 'print/export document must set data-printing')
const exporterTs = read('../src/exporter.ts')
assert.ok(/sanitizeHtmlDocument\(html\)/.test(exporterTs), 'printHtml must sanitize before writing iframe')
const postTs = read('../src/render-post.ts')
assert.ok(/if \(src\) \{/.test(postTs), 'enhanceWikilinks must treat empty/missing src as no source')
assert.ok(/applyTableWidths\(el, src\)/.test(postTs), 'export shares the editor column layout')
const tableDom = read('../src/table-dom.ts')
assert.ok(tableDom.includes("el.querySelectorAll('table')") && tableDom.includes('tableColWidths(src, ti)'),
  'export table widths must cover every table in block')

// ---- main.ts 关键接线守卫 ----
const replaceAllFn = functionSource('editor/search', 'replaceAll')
assert.ok(
  /caseSensitive: flags\.caseSensitive/.test(replaceAllFn) &&
    /wholeWord: flags\.wholeWord/.test(replaceAllFn) &&
    /regex: flags\.useRegex/.test(replaceAllFn),
  'replaceAll must pass search flags',
)
const gripFn = functionSource('editor/blocks', 'wireBlockGrip')
assert.ok(/el\.closest\('\.blk'\)/.test(gripFn) && /dataset\.index/.test(gripFn), 'block grip dragstart must read live data-index')
assert.ok(/const liveIndex = \(\): number =>/.test(main) && /mutateBlock\(\s*liveIndex\(\)/.test(main), 'table actions must read live block index')
assert.ok(/img\.closest\('\.blk'\)/.test(main), 'image load remeasure must read live block index')
const tocFn = functionSource('editor/blocks', 'fillLiveToc')
assert.ok(/remeasure\(live\)/.test(tocFn), 'fillLiveToc must remeasure after replacing DOM')
const saveAsFn = functionSource('documents/save', 'doSaveAs')
assert.ok(/revAtSave = t\.rev/.test(saveAsFn) && /t\.rev === revAtSave/.test(saveAsFn), 'doSaveAs must guard revAtSave')
const gotoFn = functionSource('documents/tabs', 'gotoTab')
assert.ok(/gotoGen/.test(gotoFn) && /if \(stale\(\)\) return/.test(gotoFn) && /sourceOf\(target\.activeBlock, id\)/.test(gotoFn), 'gotoTab needs generation guard + explicit tab source')
assert.ok(/const tab = tid\(\)/.test(functionSource('editor/completion', 'applyWikilink')) && /if \(tab !== docState\.curId \|\| block !== editorState\.activeBlock\) return/.test(main), 'wikilink/slash jobs must validate captured target')
assert.ok(/const offset = editorState\.caretRaw/.test(functionSource('editor/insert', 'insertFootnote')), 'insertFootnote must capture caret offset')
assert.ok(/const target = \{\s*tab: tid\(\),\s*block: editorState\.activeBlock,\s*caret: editorState\.caretRaw,\s*whole: editorState\.wholeDoc,?\s*\}/.test(main), 'insertImage must capture target before await')
assert.match(main, /mutateBlock\(index, \(src\) => editImage\(src, url, occurrence, [^\n]+undefined, tab\)/, 'replaceImageFile targets the exact occurrence in the captured tab')
const modalFn = functionSource('editor/focus', 'modalLayerOpen')
assert.ok(/presentView\.visible/.test(modalFn) && /mindmapView\.visible/.test(modalFn), 'modalLayerOpen must include present/mindmap')
const closeModesFn = functionSource('app/views', 'closeModeViews')
assert.ok(/\.focus\(/.test(closeModesFn), 'closeModeViews must restore editor focus')
const closeSearchFn = functionSource('editor/search', 'closeSearchPanel')
assert.ok(/style\.top = ''/.test(closeSearchFn) && /focus\(/.test(closeSearchFn), 'closing search resets top and returns focus')
assert.ok(!/localStorage\.getItem\(READING_DOCK_KEY\)/.test(main) && /removeItem\(READING_DOCK_KEY\)/.test(main), 'legacy reading dock key must be cleared')
const saveSettingsFn = functionSource('settings/controller', 'saveSettings')
assert.ok(/try\s*\{[\s\S]*await invoke\('save_settings'/.test(saveSettingsFn) && /settings = prev/.test(saveSettingsFn), 'saveSettings must rollback on failure')
const pickRootFn = functionSource('library/notes', 'pickNotesRoot')
assert.ok(/catch\s*\(e\)/.test(pickRootFn) && /reportFailure/.test(pickRootFn), 'pickNotesRoot must report failure')
const createNoteFn = functionSource('library/notes', 'createLibraryNote')
assert.ok(/catch\s*\(e\)/.test(createNoteFn) && /reportFailure/.test(createNoteFn), 'createLibraryNote must report failure')
assert.ok(/openShelfDoc\(path\)/.test(main) && /function openShelfDoc/.test(main), 'library open must report failure')
assert.ok(/let href = \(a\.getAttribute\('href'\) \|\| ''\)\.slice\(1\)/.test(main) && /decodeURIComponent\(href\)/.test(main), 'anchor decode need try/catch')
assert.ok(/fmOpen\?: boolean/.test(main) && !/let fmOpen = false/.test(main), 'front matter open state must live on Tab')
assert.ok(/tryBlockMerge/.test(main) && !/sourceOf\(other\)\)!/.test(main), 'tryBlockMerge must null-check other block source')
assert.ok(/const flags = searchPanel\.flags\(\)/.test(replaceAllFn), 'replaceAll flags captured before job')

console.log('editor-core ok')
