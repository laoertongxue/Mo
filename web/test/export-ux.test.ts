import { appSource, functionSource, styles } from './sources.ts'
// UX-05/06/07/08 接线与静态守卫（行为见 export-layout.html 真 Chrome 断言 + estimate-ux07 单测）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const root = (p: string) => read('../../' + p)
const main = appSource()
const css = styles()
const exportHtml = root('web/src/export-html.ts')
const exporter = root('web/src/exporter.ts')
const post = root('web/src/render-post.ts')
const eq = root('web/src/eq-fold.ts')
const virtual = root('web/src/virtual.ts')
const pkg = JSON.parse(root('package.json')) as { scripts: Record<string, string> }

function between(src: string, a: string, b: string): string {
  const i = src.indexOf(a)
  assert.ok(i >= 0, `missing ${a}`)
  const j = src.indexOf(b, i)
  assert.ok(j > i, `missing ${b}`)
  return src.slice(i, j)
}

// ---- UX-05：根内联排版变量、版心、BFC ----
const readingVars = between(exportHtml, 'export function readingVarsStyle', 'export async function pageStyleText')
assert.ok(/export function readingVarsStyle/.test(readingVars), 'readingVarsStyle must be exported')
assert.ok(/name\.startsWith\('--md-'\)/.test(readingVars), 'collect actual inline --md-* vars, not a hardcoded list')
assert.ok(/root\.style\.getPropertyValue\(name\)/.test(readingVars), 'read current inline values')
const pageStyle = between(exportHtml, 'export async function pageStyleText', 'export async function inlineStageImages')
assert.ok(/:root\{\$\{vars/.test(pageStyle), 'pageStyleText must append current root inline vars as :root{}')
assert.ok(/readingVarsStyle\(\)/.test(pageStyle), 'pageStyleText reads vars per call')
const stageStyle = exportHtml.slice(exportHtml.indexOf('export async function stageDocumentHtml'))
assert.ok(/calc\(var\(--md-col-w\) \+ 32px\)/.test(stageStyle) && !/max-width:760px/.test(stageStyle), 'export doc width follows --md-col-w (+32 gutter)')
const colWidth = between(exporter, 'export function currentColWidth', 'export function printHtml')
const pngStage = between(exporter, 'export function makeExportStage', 'export async function elementToPngPages')
assert.ok(/currentColWidth/.test(colWidth) && /currentColWidth\(\) \+ 32/.test(pngStage) && !/width:760px/.test(pngStage), 'PNG stage width follows --md-col-w')
const exportBlk = between(css, '#content .md-export-stage .blk {', '}')
assert.ok(/display:\s*flow-root/.test(exportBlk), 'export/PNG stage blocks must be independent BFCs')
const printRoot = between(css, "html[data-printing='1'] #print-root {", '}')
assert.ok(/width:\s*min\(calc\(var\(--md-col-w\) \+ 32px\), 100%\)/.test(printRoot), 'print stage width = min(colW+32, 100%)')
assert.ok(/margin:\s*0 auto/.test(printRoot), 'print stage centered')
const printBlk = between(css, "html[data-printing='1'] #print-root .blk {", '}')
assert.ok(/display:\s*flow-root/.test(printBlk) && /padding:\s*0 16px/.test(printBlk), 'print blocks keep 16px gutter + flow-root')

// ---- UX-06：后处理进三端 ----
const finalize = post.slice(post.indexOf('export function finalizeExportStage'))
assert.ok(/export function enhanceWikilinks/.test(post) && /export function fillStageToc/.test(post) && /export function finalizeExportStage/.test(finalize))
assert.ok(/foldEqIn\(el, src \?\? ''\)/.test(finalize), 'finalizeExportStage folds == even when src unavailable')
assert.ok(/enhanceWikilinks\(el, src \?\? ''\)/.test(finalize) && /fillStageToc\(stage, opts\.toc, opts\.sources\)/.test(finalize))
assert.ok(!/^function enhanceWikilinks/m.test(main) && /import \{ enhanceWikilinks \} from '\.\.\/render-post'/.test(main), 'editor imports shared enhanceWikilinks')
const prepPrint = functionSource('export/document', 'preparePrintStage')
assert.ok(/finalizeExportStage\(stage, \{ sources, toc: items \}\)/.test(prepPrint), 'print/PDF stage runs finalizeExportStage')
assert.ok(!/querySelectorAll<HTMLElement>\('\.blk'\)\.forEach/.test(prepPrint), 'old inline TOC loop removed from preparePrintStage')
const pngExport = functionSource('export/document', 'exportDocumentPngPages')
assert.ok(/finalizeExportStage\(stage, \{ sources, toc: items \}\)/.test(pngExport), 'PNG stage runs finalizeExportStage (includes TOC)')
const exportBlockSources = functionSource('export/document', 'exportBlockSources')
assert.ok(/exportBlockSources/.test(pngExport) && /get_document_text/.test(exportBlockSources))
const scanEq = between(eq, 'export function scanEqSpans', 'function dataSrcRange')
const foldEq = eq.slice(eq.indexOf('export function foldEqIn'))
assert.ok(/export function scanEqSpans/.test(scanEq) && /dataSrcRange\(parent, root\)/.test(foldEq) && /spans\[si\]/.test(foldEq), 'foldEqIn maps marks via source-aware scan')
assert.ok(/if \(!spans\.length\) return/.test(foldEq), 'foldEqIn keeps literal == when source has no real highlight (escaped/entity)')
assert.ok(!/prefs\.foldMarks !== false\) foldEqIn/.test(main), 'foldMarks pref must not disable == highlight rendering')
const applyPrefs = functionSource('app/sidebar', 'applyPrefs')
assert.ok(/foldMarksApplied/.test(applyPrefs) && /void editorState\.v\?\.refreshMounted\(\)/.test(applyPrefs), 'toggling foldMarks remounts/refreshes immediately')

// ---- UX-07：估算字段/公式/校准接线 ----
const blockMeta = between(virtual, 'export type BlockMeta', 'export function readU16')
assert.ok(/est_chars\?: number/.test(blockMeta) && /list_items\?: number/.test(blockMeta) && /list_depth\?: number/.test(blockMeta) && /table_cols\?: number/.test(blockMeta) && /max_cell_chars\?: number/.test(blockMeta), 'BlockMeta declares optional Rust estimator fields')
const readU16 = virtual.slice(virtual.indexOf('export function readU16'), virtual.indexOf('export function foldNum'))
assert.ok(/return \{ \.\.\.m, u16_start: m\.u16_start \+ adj\.bias \}/.test(readU16), 'readU16 preserves new fields when shifted')
const est = between(virtual, 'export function estimateHeight(', 'export function deriveCharsPerLine(')
for (const token of ['b.est_chars ?? b.chars', 'b.list_items ?? b.lines', 'b.list_depth ?? 1', 'b.front_matter', 'b.list_item_chars', 'b.list_loose', 'b.list_code_lines', 'b.table_rows', 'b.table_row_chars', 'b.html_table', 'b.para_chars']) {
  assert.ok(est.includes(token), `estimateHeight missing ${token}`)
}
const estimator = between(virtual, 'const HTML_LINE_H', 'export function deriveCharsPerLine(')
for (const token of ['b.table_cols || b.table_col_chars?.length || 2', 'b.max_cell_chars ??', 'b.lines - 2', 'b.table_row_breaks', 'b.table_col_chars', 'HTML_LINE_H']) {
  assert.ok(estimator.includes(token), `estimator missing ${token}`)
}
const calibrate = between(virtual, 'private calibrate()', 'private release(')
assert.ok(/font-family:var\(--md-body-font, var\(--md-font\)\)/.test(calibrate), 'calibrate probe follows body font (UX-12)')
assert.ok(/中文字符测试样本/.test(calibrate), 'calibrate probe uses CJK-dominant sample')
const recalibrate = between(virtual, 'private recalibrate(', 'calibratedCharsPerLine(')
assert.ok(/meta\.est_chars \?\? meta\.chars/.test(recalibrate) && /meta\.has_media/.test(recalibrate) && /calibSamples/.test(recalibrate), 'recalibrate samples use visible est_chars and skip media paragraphs')
for (const token of ['b.media_height', 'b.heavy_kind', 'b.table_col_widths', 'b.list_tree', 'b.quote_blocks', 'b.fixed_height', 'b.code_span_count']) {
  assert.ok(estimator.includes(token), `round-4 estimator missing ${token}`)
}
const fmSetter = between(virtual, 'setFrontMatterOpen(open: boolean): void {', 'private yAt(')
assert.ok(/setFrontMatterOpen\(open: boolean\)/.test(fmSetter) && /calibAttempts/.test(recalibrate), 'FM open setter + bounded calibration retry wiring')

// ---- UX-08：全选视觉与退出清理 ----
assert.ok(/\.md-sel\.whole-sel\s*\{/.test(css) && /pointer-events:\s*none/.test(between(css, '.md-sel.whole-sel {', '}')), 'whole-sel band CSS')
assert.ok(/#content\.focus-mode\.whole-selected \.blk,\s*#content\.whole-selected \.blk\s*\{[^}]*opacity:\s*1/.test(css), 'focus mode does not dim whole-doc selection')
assert.ok(/#content\.whole-selected \.md-caret\s*\{[^}]*display:\s*none/.test(css), 'caret hidden while whole-selected')
assert.ok(/function syncWholeSelection/.test(main) && /function updateWholeBand/.test(main), 'syncWholeSelection/updateWholeBand')
assert.ok(/function applyFocusMark\(\)[\s\S]{0,240}syncWholeSelection\(\)/.test(main), 'applyFocusMark syncs whole selection')
const selAll = functionSource('editor/select-all', 'selectAll')
assert.ok(/drawCaret\(\)/.test(selAll) && /applyFocusMark\(\)/.test(selAll), 'selectAll hides caret via drawCaret')
const exitSel = functionSource('editor/select-all', 'exitWholeSelection')
assert.ok(/wholeDoc = false/.test(exitSel) && /clearSpan\(\)/.test(exitSel) && /applyFocusMark\(\)/.test(exitSel), 'exitWholeSelection clears class/band via applyFocusMark')
assert.ok(/e\.key === 'Escape' && editorState\.wholeDoc/.test(main) && /else if \(editorState\.wholeDoc\) void exitWholeSelection\(\)/.test(main), 'Esc exits whole selection')
const onKey = functionSource('editor/keyboard', 'onKey')
assert.ok(/wholeDoc[\s\S]{0,180}ArrowLeft[\s\S]{0,180}exitWholeSelection/.test(onKey), 'arrow keys exit whole selection to doc start/end')
const applyEdit = functionSource('editor/patch', 'applyEdit')
assert.ok(/wholeDoc = false/.test(applyEdit) && /applyFocusMark\(\)/.test(applyEdit), 'applyEdit clears whole selection visuals')
assert.ok(/function clearSpanPaint\(\)\s*\{[\s\S]{0,220}syncWholeSelection\(\)/.test(main), 'clearSpanPaint keeps/restores whole band')
assert.ok(/scroller\.addEventListener\([\s\S]{0,120}updateWholeBand\(\)/.test(main), 'whole band follows scroll')
assert.ok(/applyFocusMark\(\)\s*drawCaret\(\)\s*\}\s*$/.test(functionSource('documents/tabs', 'gotoTab')), 'tab switch syncs whole selection')

// 测试注册
assert.ok(pkg.scripts.test.includes('--test') && pkg.scripts.test.includes('web/test/*.test.ts'))
for (const file of ['estimate-ux07.test.ts', 'export-ux.test.ts']) {
  assert.ok(read(file).trim(), file + ' must exist in the discovered test suite')
}

console.log('export-ux guards ok')
