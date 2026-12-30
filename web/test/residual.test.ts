import { appSource, uiSource, functionSource, styles } from './sources.ts'
// 剩余限制收敛：更新下载进度/取消、macOS PDF 纸张设置、自包含 HTML 导出、拼写滚动重扫。
import assert from 'node:assert/strict'
import { transformWithOxc } from 'vite'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = appSource()
const ui = uiSource()
const css = styles()
const readme = read('../../README.md')
const lib = read('../../src-tauri/src/lib.rs')
const exportRs = read('../../src-tauri/src/app/export.rs')
const exportTs = read('../src/export-html.ts')

// ---- P2-10 更新下载进度与取消 ----
const updateFlow = functionSource('app/updates', 'downloadUpdateWithProgress')
assert.ok(/async function downloadUpdateWithProgress\(/.test(updateFlow), 'progress helper missing')
assert.ok(/update-download-progress/.test(updateFlow) && /cancel_update_download/.test(updateFlow), 'frontend must listen progress + call cancel')
assert.ok(/id = 'update-toast'/.test(updateFlow) && /正在下载更新…/.test(updateFlow) && /正在取消更新下载/.test(updateFlow), 'update toast UI missing')
assert.ok(/#fail-toast, #update-toast/.test(css), 'toast style should cover progress toast')
assert.ok(/static UPDATE_CANCEL: AtomicBool/.test(lib), 'Rust cancel flag missing')
assert.ok(/fn cancel_update_download\(\)/.test(lib) && /cancel_update_download,\n/.test(lib), 'cancel command not registered')
assert.ok(/fn save_update_stream_with\(/.test(lib) && /fn 更新下载_取消回调清理半成品/.test(lib), 'cancellable stream + test missing')
assert.ok(/"update-download-progress", \(0u64, total\)/.test(lib) && /"update-download-progress", \(bytes, total\)/.test(lib), 'Rust progress events missing')
assert.ok(/UPDATE_CANCEL\.load\(Ordering::SeqCst\)/.test(lib) && /UPDATE_CANCEL\.store\(false/.test(lib), 'cancel reset/check missing')

// 在 Node 中单独执行实际筛选函数，避免初始化 Tauri、设置及 DOM。
const picker = functionSource('app/updates', 'compatiblePackages')
const { code } = await transformWithOxc('export ' + picker, 'picker.ts')
const { compatiblePackages: compatible } = await import('data:text/javascript,' + encodeURIComponent(code))
const assets = [
  'Mo_1_arm64.msi', 'Mo_1_x64-setup.exe', 'Mo_1_x64.msi', 'Mo_1_x64-uninstall.exe',
  'Mo_1_arm64.deb', 'Mo_1_amd64.AppImage', 'Mo_1_amd64.deb', 'Mo_1.deb',
  'Mo_1_macOS_aarch64.dmg', 'Mo_1_macOS_x64.dmg',
].map((name) => ({ name, browser_download_url: 'download/' + name }))
const urls = (os: string, arch: string) => compatible(assets, os, arch).map((p: { url: string }) => p.url)
assert.deepEqual(urls('windows', 'x86_64'), ['download/Mo_1_x64.msi', 'download/Mo_1_x64-setup.exe'])
assert.deepEqual(urls('windows', 'aarch64'), ['download/Mo_1_arm64.msi'])
assert.deepEqual(urls('linux', 'x86_64'), ['download/Mo_1_amd64.deb', 'download/Mo_1_amd64.AppImage'])
assert.deepEqual(urls('linux', 'aarch64'), ['download/Mo_1_arm64.deb'])
assert.deepEqual(urls('macos', 'arm64'), ['download/Mo_1_macOS_aarch64.dmg'])
assert.deepEqual(urls('macos', 'x86_64'), ['download/Mo_1_macOS_x64.dmg'])
assert.deepEqual(urls('linux', 'arm'), [])
assert.deepEqual(urls('unknown', 'x86_64'), [])
const check = functionSource('app/updates', 'checkUpdates')
assert.match(check, /await choosePackage[\s\S]*if \(!url\) return[\s\S]*downloadUpdateWithProgress\(url\)/)
assert.match(check, /revealItemInDir\(p\)/)
assert.doesNotMatch(check, /openPath\(|openUrl\(p\)/)

// ---- P2-14 macOS 导出 PDF 走系统打印面板（纸张/边距生效），Windows/Linux 保持直出 ----
const pdfFn = functionSource('export/document', 'exportPdfDirect')
assert.ok(/os === 'macos'/.test(pdfFn) && /await printDocument\(\)/.test(pdfFn), 'macOS PDF must use print panel')
assert.ok(/存储为 PDF/.test(pdfFn), 'macOS PDF should tell user how to save')
assert.ok(/preparePrintStage\(\)/.test(pdfFn.slice(pdfFn.indexOf("os === 'macos'"))), 'Windows/Linux direct PDF path must remain')
assert.ok(/macOS 导出 PDF 走系统打印面板/.test(ui) && /pageSelect\(papers\)/.test(ui) && /pageSelect\(margins\)/.test(ui), 'settings hint must explain macOS print path')
assert.equal(/macOS 直出固定 A4|macOS 直出 PDF 仍固定/.test(readme + ui), false, 'outdated macOS A4 direct claim remains')
assert.ok(/纸张与边距对打印、Windows\/Linux 直出 PDF 与 macOS 打印面板/.test(readme), 'README PDF settings claim')

// ---- P2-16 自包含 HTML 导出（前端渲染台 + 内联 CSS/字体 + 本地图 data URL）----
const htmlFn = main.slice(main.indexOf("if (kind === 'html')"), main.indexOf("if (kind === 'pdf')"))
assert.ok(/preparePrintStage\(false\)/.test(htmlFn) && /stageDocumentHtml\(stage/.test(htmlFn), 'HTML export must use the rendered stage without switching the active window to print layout')
assert.ok(/export_html_file[\s\S]{0,120}html,/.test(htmlFn), 'HTML export must pass rendered html')
assert.ok(/export async function pageStyleText\(\): Promise<string>/.test(exportTs) && /export async function inlineCssAssets/.test(exportTs), 'CSS/font inlining missing')
assert.ok(/await pageStyleText\(\)/.test(exportTs), 'stageDocumentHtml must await inlined CSS')
assert.ok(/raw\.startsWith\('data:'\)/.test(exportTs), 'CSS url inliner missing filters')
assert.ok(/import \{ stageDocumentHtml \} from '\.\.\/export-html'/.test(main), 'main must use export-html module')
assert.ok(/html: Option<String>/.test(lib) && /Some\(rendered\) => rendered/.test(lib) && /None => with_doc/.test(lib), 'Rust export_html_file should accept rendered HTML with fallback')
assert.ok(/自包含 HTML/.test(readme) && !/公式为源码文本/.test(readme), 'README should claim self-contained HTML accurately')
assert.equal(/公式为源码文本/.test(ui), false, 'UI must not claim formula source text for HTML export')
assert.ok(/常规导出由前端渲染台生成自包含 HTML/.test(exportRs), 'export.rs fallback comment')

// ---- P2-25 拼写：挂载/滚动后重算（当前可见块都被检查，不只是首屏）----
const mountStart = main.indexOf('wireBlockGrip(el, i)')
const mountEnd = main.indexOf('prefetchViewport(from, count)', mountStart)
assert.ok(mountStart >= 0 && mountEnd > mountStart, 'mount and prefetch boundaries')
const spellMount = main.slice(mountStart, mountEnd)
assert.match(spellMount, /afterEnhance\(el\)/)
assert.ok(/if \(configState\.prefs\.spellcheck\) scheduleSpellSoon\(420\)/.test(spellMount), 'mount should schedule respell')
const spellScroll = main.slice(main.indexOf('let scrollTick = 0'), main.indexOf('// 顶栏高度会变'))
assert.ok(/if \(configState\.prefs\.spellcheck\) scheduleSpellSoon\(420\)/.test(spellScroll), 'scroll should schedule respell')
const scheduleSoon = functionSource('editor/spelling', 'scheduleSpellSoon')
const scheduleSpell = functionSource('editor/spelling', 'scheduleSpell')
assert.ok(/function scheduleSpellSoon/.test(scheduleSoon) && /clearSpellMarks\(\)\n  void \(async/.test(scheduleSpell), 'stale marks must clear before respell')

console.log('residual ok')
