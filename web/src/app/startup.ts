import { releaseColorGlyphs } from '../editor/color-glyphs'
import { ViewportCache } from '../viewport-cache'
import { repeatedTemplate } from '../documents/open-meta'
import type { BlockMeta } from '../virtual'
import { requireActions } from './connect'
import { baseCommands, scrollToSelection } from './palette'
import { cancelCaretFrame, scheduleDrawCaret } from '../editor/overlay'
import { elementsOf, scroller, spacer, content } from './dom'
import { sourceOf, rememberMounted } from '../editor/block-source'
import { wireProxy } from '../editor/proxy-input'
import { proxy } from '../editor/instance'
import { applySettings, openSettings } from '../settings/controller'
import { configState, initLibraryLayout } from '../settings/preferences'
import { invoke, connectDocumentChannel } from '../editor/document-channel.ts'
import type { Settings } from '../ui'
import { observeTabStrip } from '../ui/tabs'
import { applyRevealPhrase } from './help'
import { isMac } from '../shortcuts'
import { resolveStartupSource } from '../shell-flow'
import { editorState } from '../editor/session'
import { Virtualizer } from '../virtual'
import { installLongScroll } from '../long-scroll'
import { restoreDetailsOpen } from '../editor/details'
import { focusMode, toggleFocusMode, toggleTypewriterMode, toggleZenMode } from '../editor/modes'
import { renderMath } from '../render-math'
import { diagramViewport } from './diagram-viewport'
import { resolveLocalImages } from '../editor/media'
import { activateBlock } from '../editor/activation'
import { enhanceWikilinks } from '../render-post'
import { wireFrontMatter } from '../editor/front-matter'
import { foldEqIn } from '../eq-fold'
import { applyImageWidths } from '../editor/images'
import { isTable, isHtmlTable } from '../markup-edit'
import { annotateHtmlTables, applyTableWidths } from '../table-dom'
import { wireTable } from '../editor/tables'
import { wireDocAnchors, wireBlockGrip, wireLinkHints, fillLiveToc } from '../editor/blocks'
import { paintFindMarks } from '../editor/find-marks'
import { scheduleSpellSoon } from '../editor/spelling'
import { relayoutSoon, syncSrcButtons, syncTopbarHeight } from './layout'
import { tid, docState, cur } from '../documents/session'
import { editTimings, beginEmptyEdit } from '../editor/typing'
import { autosaveSecs, autosaveTimer } from '../documents/drafts'
import { openDoc, newDoc } from '../documents/open'
import { wirePositions } from '../documents/position'
import type { DocMeta } from './types'
import { lineOfCaret, reportFailure, renderStats, statusState, updateDocInfo, updateDocStats, updateDirtyUI } from './status'
import { wireInput } from '../editor/input'
import { paintShortcutChrome } from './shortcuts'
import { library, sidebarSearchEl, backlinksPanel, outlinePanel } from '../library/sidebar'
import { openManyPaths } from '../documents/files'
import {
  readingPanel,
  readingDocked,
  applyReadingDock,
  syncReadingDockForWidth,
  positionReadingPanel,
} from '../settings/reading-panel'
import { wireSidebarChrome, applyWorkspaceGeometry, applyPrefs, setSidebarTab } from './sidebar'
import { wireWelcome, updateWelcome, welcomeState } from './welcome'
import { listenOpenRequests, listenClose, listenDragDrop } from './desktop'
import { renderTabBar } from '../documents/tabs'
import { handleEnter } from '../editor/keyboard'
import { median, p95 } from '../diagnostics/metrics'
import { openMindmap, openPresent } from './views'
import { setOutline } from '../library/outline'
import { toggleSourceMode, toggleSplitPreview } from '../editor/source'

// --- 打开 ---------------------------------------------------------------

export async function main() {
  requireActions()
  performance.mark('mo-start')
  // macOS 的标题栏与书架需要为交通灯预留空间，首轮测量前就确定几何。
  // 原生平台查询仍是最终依据，避免正常启动时重复写入同一个属性。
  const root = document.documentElement
  if (isMac()) root.dataset.platform = 'macos'
  wireProxy()
  // macOS WKWebView：代理 opacity:0 压 CJK 方块光标；WebView2 不加，避免候选窗错位。
  {
    const ua = navigator.userAgent
    if (/AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua)) {
      document.documentElement.classList.add('md-webkit')
      if (isMac()) void connectDocumentChannel()
    }
  }
  // 左侧书架：一棵树（筛文件 / 双链也在书架里切换）；大纲是右侧停靠栏。
  const shelfBody = document.querySelector<HTMLElement>('#sidebar-body')!
  shelfBody.appendChild(library.el)
  shelfBody.appendChild(sidebarSearchEl)
  shelfBody.appendChild(backlinksPanel.el)
  document.querySelector('#workarea')!.appendChild(outlinePanel.el)
  // 先确定两侧栏和正文内边距，避免首批块按未停靠的宽度排版后又整屏重绘。
  configState.settings = await invoke<Settings>('load_settings')
  initLibraryLayout()
  applyWorkspaceGeometry()
  // 兼容旧版仅保存在 WebView 偏好的隐私开关。任一侧关闭时优先保护历史。
  if (configState.settings.recent_hidden) configState.prefs.recordRecent = false
  if (!configState.prefs.recordRecent) {
    sessionStorage.removeItem('md-path')
    if (!configState.settings.recent_hidden) {
      configState.settings.recent_hidden = true
      await invoke('save_settings', {settings: configState.settings})
        .then(() => invoke('refresh_app_menu'))
        .catch(() => reportFailure('最近文件菜单隐藏失败，请在设置中重新保存'))
    }
  }
  applySettings()
  void invoke<string>('app_platform')
    .then((os) => {
      if (root.dataset.platform !== os) root.dataset.platform = os
      applyRevealPhrase(os, baseCommands)
    })
    .catch(() => undefined)

  const pending = await invoke<string[]>('take_pending_paths')
  // 外部打开请求优先；HMR/刷新用 sessionStorage；冷启动按「通用 → 启动」。
  // 「恢复上次打开」必须走 claim_recent：Rust open_document 只接受本次授权过的路径。
  const startupSource = resolveStartupSource(
    pending,
    sessionStorage.getItem('md-path'),
    configState.prefs.startup,
    configState.settings.recent,
    configState.prefs.recordRecent,
  )
  let path: string | null = null
  if (startupSource.kind === 'path') path = startupSource.path
  else if (startupSource.kind === 'recent') {
    try {
      path = await invoke<string | null>('claim_recent', { index: startupSource.index })
    } catch {
      path = null
    }
  }
  // sessionStorage 的路径重启后也补一次授权：若它仍在 recent 里，claim_recent 会重新 grant。
  if (path && startupSource.kind === 'path' && !pending[0]) {
    const recentIndex = configState.settings.recent.indexOf(path)
    if (recentIndex >= 0) {
      try {
        const granted = await invoke<string | null>('claim_recent', { index: recentIndex })
        if (granted) path = granted
      } catch {
        /* 保留原路径再试 openDoc */
      }
    }
  }

  performance.mark('mo-path-ready')
  const t0 = performance.now()
  const mounts = new WeakMap<HTMLElement, symbol>()
  // 公式、表格、图片与查找高亮会在同一轮挂载中完成，避免逐块来回读写布局。
  const enhanced = new Set<HTMLElement>()
  const mounting = new Map<HTMLElement, () => void>()
  let mountFrame = 0
  function releaseMount(el: HTMLElement) {
    mounts.delete(el)
    enhanced.delete(el)
    mounting.get(el)?.()
    mounting.delete(el)
  }
  function nextPaintFor(el: HTMLElement): Promise<void> {
    return new Promise(resolve => {
      mounting.set(el, resolve)
      if (mountFrame) return
      mountFrame = requestAnimationFrame(() => {
        mountFrame = 0
        for (const finish of mounting.values()) finish()
        mounting.clear()
      })
    })
  }
  let enhanceFrame = 0
  window.addEventListener('mo-tab-changed', () => {
    cancelCaretFrame()
    if (mountFrame) cancelAnimationFrame(mountFrame)
    mountFrame = 0
    for (const el of mounting.keys()) releaseMount(el)
    releaseColorGlyphs()
    if (enhanceFrame) cancelAnimationFrame(enhanceFrame)
    enhanceFrame = 0
    enhanced.clear()
    viewportSource.clear()
    templates.clear()
    predicted = undefined
    viewportTab = ''
    viewportRev = -1
  })
  const afterEnhance = (el: HTMLElement) => {
    enhanced.add(el)
    if (enhanceFrame) return
    enhanceFrame = requestAnimationFrame(() => {
      enhanceFrame = 0
      const first = editorState.v.remeasureMounted(enhanced)
      enhanced.clear()
      if (first !== undefined && (editorState.atDocumentEnd || editorState.activeBlock >= first)) scheduleDrawCaret()
      paintFindMarks(false)
    })
  }
  let lastScroll = -Infinity
  scroller.addEventListener('scroll', () => { lastScroll = performance.now() }, { passive: true })
  let lastInput = -Infinity
  const markInput = () => { lastInput = performance.now() }
  for (const event of ['compositionstart', 'compositionupdate', 'compositionend', 'input']) {
    proxy.ta.addEventListener(event, markInput)
  }
  const waitForScroll = async (current: () => boolean, diagram = false) => {
    while (current()) {
      // 图表测量会占用主线程，回到文首继续组字时先保留源码，停笔后再排版。
      const now = performance.now()
      const delay = Math.max(lastScroll + 100 - now, diagram ? lastInput + 180 - now : 0)
      if (diagram && (proxy.ime.isComposing || editorState.srcComposing)) {
        await new Promise(resolve => setTimeout(resolve, 100))
        continue
      }
      if (delay <= 0) break
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
  const diagrams = diagramViewport(scroller, current => waitForScroll(current, true))
  installLongScroll(scroller, spacer)
  editorState.v = new Virtualizer(
    scroller,
    spacer,
    content,
    async (from, count) => {
      const owner = cur()
      if (owner?.closing) return []
      try {
        return await fetchBlocks(from, count)
      } catch (error) {
        if (owner?.closing || cur() !== owner) return []
        throw error
      }
    },
    (el, i) => {
      if (i === editorState.activeBlock) scheduleDrawCaret()
      // details 展开态跨重渲染保留（否则块内打一个字就闭合）；高度变了立即重新量。
      if (restoreDetailsOpen(el, i)) editorState.v?.remeasure(i)
      // 专注模式：重挂当下就标 .focus，避免先以 0.3 透明度上屏再闪亮。
      // 启动/刚打开文档时 activeBlock 可能还是 -1：以视口块作为当前块。
      if (focusMode && !editorState.wholeDoc) {
        // activeBlock 可能不在视口（长文全选删除后撤销恢复：caret_block=0 而 scroll 在文末）；
        // 节点没挂载时回退到视口块，否则没有任何 .focus → 整篇 0.3 透明（真机复现）。
        let want = editorState.activeBlock >= 0 ? editorState.activeBlock : (editorState.v?.viewportBlock() ?? -1)
        if (want >= 0 && !editorState.v?.nodeAt(want)) want = editorState.v?.viewportBlock() ?? -1
        if (i === want) el.classList.add('focus')
      }
      // 前端渲染的重元素（KaTeX / mermaid / 本地图片）：块挂上之后才处理。
      const mountedTab = cur()
      if (mountedTab?.closing) return
      void (async () => {
        // 同一块的 HTML 未变化时也可能再次 onMount。
        releaseMount(el)
        diagrams.release(el)
        const mark = Symbol()
        mounts.set(el, mark)
        const current = () => {
          i = Number(el.dataset.index)
          return !mountedTab?.closing && mountedTab === cur() && mounts.get(el) === mark && editorState.v.nodeAt(i) === el
        }
        // 先绑定独立图片的尺寸与操作元数据。滚动、输入期间只延迟解码，
        // 不能让刚出现的图片在用户已经点击时仍然没有缩放手柄。
        const hasImage = !!el.querySelector('img')
        let earlySource: Promise<string | null> | undefined
        if (hasImage) {
          const owner = cur()
          const cached = owner && viewportTab === owner.id && viewportRev === owner.rev ? viewportSource.get(i) : undefined
          if (cached !== undefined) applyImageWidths(el, cached)
          else if (owner && i !== editorState.activeBlock) {
            const rev = owner.rev
            earlySource = sourceOf(i, owner.id).then(raw => {
              if (!raw || !current() || owner !== cur() || rev !== owner.rev) return null
              applyImageWidths(el, raw)
              return raw
            }).catch(() => null)
          }
        }
        // 先挂载整屏正文，再处理附加控件。避免滚动时逐块交替读写布局。
        if (performance.now() - lastScroll < 70 && i !== editorState.activeBlock) {
          await nextPaintFor(el)
          if (!current()) return
        }
        // 快速滚过的公式、图表与图片不触发排版和图片 IPC。
        if (performance.now() - lastScroll < 70 && el.querySelector('img,code.language-mermaid,[data-math-style]')) {
          await waitForScroll(current)
          if (!current()) return
        }
        // 预取或滚回正文时，非活动块的媒体增强不与连续输入争用主线程。
        if (i !== editorState.activeBlock && performance.now() - lastInput < 120 &&
            el.querySelector('img, [data-math-style], code.language-mermaid')) {
          await waitForScroll(current, true)
          if (!current()) return
        }
        if (el.querySelector('[data-math-style], .language-katex, .language-math, code.math') || el.textContent?.includes('$')) {
          await renderMath(el)
        }
        if (!current()) return
        if (el.querySelector('code.language-mermaid')) {
          diagrams.watch(el, current, () => {
            afterEnhance(el)
          })
        }
        if (hasImage) await resolveLocalImages(el, i)
        // patchBlocks 同步调用挂载回调，当前块的源码要等本次 applyEdit 完成才是新值。
        // 否则 /目录 等命令仍会按旧查询做增强。
        else if (i === editorState.activeBlock) await Promise.resolve()
        if (!current()) return
        const tab = cur()
        const cached = tab && viewportTab === tab.id && viewportRev === tab.rev ? viewportSource.get(i) : undefined
        const meta = tab?.blocks[i]
        const src = i === editorState.activeBlock && editorState.activeRaw ? editorState.activeRaw : cached ?? await earlySource ?? await sourceOf(i)
        if (!current()) return
        if (meta && tab?.blocks[i] === meta && src != null) rememberMounted(el, meta, src)
        if (!src || src.includes('[[')) enhanceWikilinks(el, src ?? undefined)
        if (meta?.front_matter || el.querySelector('.md-fm')) wireFrontMatter(el, i)
        // `==高亮==` 是正式渲染语法，与「标记在光标离开后是否收起」无关；旧门控让 foldMarks=false
        // 时高亮彻底变成字面 ==高亮==（与 **粗体** 行为不一致）。始终折叠。
        if (src?.includes('==')) foldEqIn(el, src)
        if (src) {
          if (hasImage) applyImageWidths(el, src)
          if (el.querySelector('table') && (isTable(src) || isHtmlTable(src))) {
            annotateHtmlTables(el, src)
            applyTableWidths(el, src)
            wireTable(el, i, src)
          }
        }
        wireDocAnchors(el)
        wireBlockGrip(el, i)
        wireLinkHints(el)
        if (src?.includes('[[')) void fillLiveToc(el, src)
        afterEnhance(el)
        if (configState.prefs.spellcheck) scheduleSpellSoon(420)
      })().catch(error => {
        if (mountedTab?.closing || cur() !== mountedTab) return
        throw error
      })
    },
    (from, count) => {
      if (!proxy.ime.isComposing && performance.now() - lastInput > 50) prefetchViewport(from, count)
    },
    el => {
      releaseMount(el)
      diagrams.release(el)
    },
    () => `${docState.curId}\u0000${cur()?.path ?? ''}`,
  )
  // 调试钩子：调估算器时用 CDP 直接对账"估算 vs 真实"。
  ;(window as unknown as { __md: Virtualizer }).__md = editorState.v
  // 调试钩子：Rust 的每个命令都要带 tab id，验收脚本要拿它。
  ;(window as unknown as { __mdTab: () => string }).__mdTab = () => tid()
  // 调试钩子：编辑路径的分段耗时（invoke 往返 / applyEdit）。
  ;(window as unknown as { __mdEditTimings: number[] }).__mdEditTimings = editTimings
  // 调试钩子：自动保存定时器的状态（验收脚本要看它有没有真的挂上）。
  ;(window as unknown as { __mdAutosave: () => { secs: number; armed: boolean } }).__mdAutosave = () => ({
    secs: autosaveSecs,
    armed: autosaveTimer !== 0,
  })
  ;(window as unknown as { __mdGrant: (path: string) => Promise<void> }).__mdGrant = (path) =>
    invoke('debug_grant_path', { path })
  ;(window as unknown as { __mdOpen: (path: string) => Promise<unknown> }).__mdOpen = (path) => openDoc(path, true)
  ;(window as unknown as { __mdSource: () => Promise<string> }).__mdSource = () =>
    invoke('get_document_text', { tab: tid() })
  ;(window as unknown as { __mdPath: () => string }).__mdPath = () => docState.docPath
  ;(window as unknown as { __mdFocusEditor: () => Promise<boolean> }).__mdFocusEditor = async () => {
    if (editorState.v.metaCount() === 0) beginEmptyEdit()
    else {
      await editorState.v.scrollTo(0)
      const src = await sourceOf(0)
      if (src !== null) await activateBlock(0, src, src.length)
    }
    proxy.ta.focus()
    return document.activeElement === proxy.ta
  }

  let meta: DocMeta
  try {
    meta = path ? await openDoc(path, false) : await newDoc()
  } catch (e) {
    renderStats(`没打开：${String(e)}`)
    meta = await newDoc()
  }
  performance.mark('mo-document-ready')
  const tMeta = performance.now()
  await editorState.v.whenSettled()
  const tFirst = performance.now()
  if (configState.prefs.recordRecent) sessionStorage.setItem('md-path', docState.docPath)
  if (path) statusState.lastSavedAt = Date.now()

  wireInput()
  wirePositions(scrollToSelection, lineOfCaret)
  paintShortcutChrome()
  // 冷启动多文件（Finder 多选/命令行多个）：首篇已打开，其余逐个开新标签。
  if (pending.length > 1) void openManyPaths(pending.slice(1))
  void invoke<string>('app_version')
    .then((v) => {
      const badge = document.getElementById('brand-ver')
      if (badge && v) badge.textContent = `v${v}`
    })
    .catch(() => undefined)
  if (readingDocked) applyReadingDock(true, false)
  wireSidebarChrome()
  wireWelcome()
  applyPrefs()
  syncSrcButtons()
  updateDocInfo()
  updateWelcome()
  syncTopbarHeight()
  document.getElementById('app')!.removeAttribute('aria-busy')
  welcomeState.shellReady = true
  // 首屏先等面板与字体就绪。以实际版心宽度为准：宽屏上侧栏变化不一定改变折行。
  let lastColumnWidth = content.clientWidth
  let resizeFrame = 0
  const viewport = new ResizeObserver(() => {
    const width = content.clientWidth
    if (width !== lastColumnWidth) {
      lastColumnWidth = width
      if (width > 0) relayoutSoon(40)
    }
    if (!resizeFrame) resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0
      if (scroller.clientHeight > 0) editorState.v.update()
    })
  })
  viewport.observe(scroller)
  scroller.addEventListener(
    'scroll',
    () => {
      if (!editorState.v?.nodeAt(editorState.activeBlock)) document.getElementById('math-bar')?.remove()
    },
    { passive: true },
  )
  // 窗口变化引起的正文宽度变化交给上面的 ResizeObserver。
  let resizeTimer = 0
  window.addEventListener('resize', () => {
    syncReadingDockForWidth()
    if (readingPanel.visible) positionReadingPanel()
    clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(updateDocStats, 120)
  })
  // 字体加载后必须重新测量。与面板变宽、阅读设置共用一次排版任务。
  const settleLayout = () => {
    lastColumnWidth = content.clientWidth
    relayoutSoon(0)
    updateDocStats()
  }
  void document.fonts.ready.then(settleLayout)
  // 大纲高亮与“第 N 行”跟着视口走（没点过正文时以视口顶部块为准）。
  let scrollTick = 0
  scroller.addEventListener(
    'scroll',
    () => {
      if (scrollTick) return
      scrollTick = requestAnimationFrame(() => {
        scrollTick = 0
        outlinePanel.setCurrent(editorState.activeBlock >= 0 ? editorState.activeBlock : editorState.v.viewportBlock())
        if (editorState.activeBlock < 0) updateDirtyUI()
        if (configState.prefs.spellcheck) scheduleSpellSoon(420)
      })
    },
    { passive: true },
  )
  // 顶栏高度会变（标签行换行、状态栏文字变长、字号缩放）→ 用 ResizeObserver 跟着改。
  // 只在启动时量一次的话，滚动容器的 padding 会比顶栏矮一截（实测 53 vs 71）：
  // 文档顶部被顶栏盖住，顶部那一条还点不到（右键菜单弹不出来、Ctrl+1 不生效都是它引起的）。
  let topbarFrame = 0
  new ResizeObserver(() => {
    if (!topbarFrame) topbarFrame = requestAnimationFrame(() => {
      topbarFrame = 0
      syncTopbarHeight()
    })
  }).observe(document.querySelector<HTMLElement>('#topbar')!)
  observeTabStrip(document.getElementById('tabs')!)
  // 应用已运行时再双击 .md → 单实例插件 → Rust 发事件 → 这里打开。
  void listenOpenRequests()
  void listenClose()
  // 拖进来的 .md 文件（FA.6）
  void listenDragDrop()
  renderTabBar()

  const elements = elementsOf()
  statusState.baseParts = [
    `${(meta.byte_len / 1024).toFixed(0)} KB`,
    `${meta.block_count} 块`,
    `挂载 ${editorState.v.mountedCount()} 块 / ${elements} 元素`,
    `取索引 ${(tMeta - t0).toFixed(1)} ms`,
    `首屏 ${(tFirst - tMeta).toFixed(1)} ms（布局 ${editorState.v.firstLayoutMs().toFixed(1)} ms）`,
    `总 ${(tFirst - t0).toFixed(1)} ms`,
    // 首屏高度校正的位移：估算高度换成真实高度时，视口里的块挪了多远。
    `首屏校正 ${editorState.v.driftPx().toFixed(1)} px`,
    `每行 ${editorState.v.calibratedCharsPerLine().toFixed(0)} 字`,
    `估算偏差 ${editorState.v.worstKind()}`,
  ]
  renderStats()
  const params = new URLSearchParams(location.search)
  if (params.has('all')) {
    const m = await editorState.v.measureAll()
    statusState.baseParts.push(
      `估算总高 ${(m.estimated / 1000).toFixed(1)}k px / 真实 ${(m.real / 1000).toFixed(1)}k px / 误差 ${m.errorPct.toFixed(2)}%`,
    )
  }
  // ?bench=N → M1.2 验收：程序化滚动 N 步，收集帧间隔
  if (params.has('bench')) {
    const b = await editorState.v.benchScroll(Number(params.get('bench')) || 120)
    statusState.baseParts.push(
      `滚动 中位 ${b.median.toFixed(1)} ms / P95 ${b.p95.toFixed(1)} ms / 跳动 ${editorState.v.driftPx().toFixed(1)} px`,
    )
  }
  renderStats()

  // ?selftest / ?diag：验收脚本可直接触发段落换行（生产路径不挂全局）。
  if (params.has('selftest') || params.has('diag') || params.has('verify')) {
    ;(window as unknown as { __mdHandleEnter: (shift?: boolean) => boolean }).__mdHandleEnter = (shift = false) =>
      handleEnter(!!shift)
  }

  // ?selftest=1 → M2 验收：IME 6/6 + caret 往返 + 按键上屏 + Enter/ZWSP
  if (params.has('selftest')) {
    try {
      const { runSelfTest, runModuleSelfTests } = await import('../diagnostics/verify')
      const r = await runSelfTest()
      renderStats(r + '｜' + (await runModuleSelfTests()))
    } catch (e) {
      // 自检挂掉要**看得见**：之前异常被 promise 吞掉，状态栏一直停在基线数据，
      // 看起来像"自检没跑"（多标签改造漏传 tab 就是这样被藏住的）。
      renderStats(`自检抛异常：${String(e)}`)
    }
  }
  // ?ui=appearance|mindmap|present|backlinks|outline|source|split → 验收入口（不依赖前台快捷键）
  const uiShot = params.get('ui')
  if (uiShot === 'appearance') void openSettings('appearance')
  else if (uiShot === 'mindmap') void openMindmap()
  else if (uiShot === 'present') void openPresent()
  else if (uiShot === 'backlinks') setSidebarTab('backlinks')
  else if (uiShot === 'outline') setOutline(true)
  else if (uiShot === 'source') void toggleSourceMode()
  else if (uiShot === 'split') void toggleSplitPreview()
  else if (uiShot === 'focus') {
    toggleFocusMode()
    void (window as unknown as { __mdFocusEditor?: () => Promise<boolean> }).__mdFocusEditor?.()
  } else if (uiShot === 'typewriter') toggleTypewriterMode()
  else if (uiShot === 'zen') toggleZenMode(true)

  // ?verify=1 → 总验收：滚动 + 编辑 + 定位（含"滚动中输入"）
  if (params.has('verify')) {
    const W = window as unknown as { __verifyStage?: string }
    try {
      const { runSelfTest, driftText, benchScrollType } = await import('../diagnostics/verify')
      W.__verifyStage = 'benchScroll'
      editorState.v.resetDrift()
      const b = await editorState.v.benchScroll(120)
      const d1 = driftText()
      W.__verifyStage = 'scrollType'
      editorState.v.resetDrift()
      const st = await benchScrollType(30)
      const d2 = driftText()
      W.__verifyStage = 'selftest'
      const r = await runSelfTest()
      renderStats(
        `滚动 中位 ${b.median.toFixed(1)} ms / P95 ${b.p95.toFixed(1)} ms / 跳动 ${d1}` +
          `｜滚动中输入 中位 ${median(st).toFixed(1)} ms / P95 ${p95(st).toFixed(1)} ms（n=${st.length}）/ 跳动 ${d2}` +
          `｜${r}`,
      )
      W.__verifyStage = 'done'
    } catch (e) {
      const stage = W.__verifyStage
      W.__verifyStage = 'error'
      renderStats(`验收异常（${stage}）：${String(e)}`)
    }
  }
}

// 缓存限定在一个标签页的同一版本内，单块最多 8 KiB。
let viewportTab = ''
let viewportRev = -1
const viewportSource = new Map<number, string>()
const recentViews = new ViewportCache()
type ViewRow = [string, string | null]
const templates = new Map<BlockMeta, ViewRow>()

// 预取只保留一屏，不创建 DOM。切换文档或编辑后，旧版本不得命中。
let predicted: { tab: NonNullable<ReturnType<typeof cur>>; rev: number; from: number; rows: ViewRow[] } | undefined
let loadingPrediction = false
function prefetchViewport(from: number, count: number) {
  const tab = cur()
  if (!tab || tab.closing || loadingPrediction || tab.blocks.length < 100 || tab.blocks.length < from + count) return
  const rev = tab.rev
  if (predicted?.tab === tab && predicted.rev === rev && predicted.from === from && predicted.rows.length >= count) return
  if (!rev && viewportTab === tab.id && tab.blocks.slice(from, from + count).every(b => {
    const key = repeatedTemplate(b)
    return key && templates.has(key)
  })) return
  loadingPrediction = true
  void invoke<ViewRow[]>('get_viewport', { tab: tab.id, from, count }).then(rows => {
    if (cur() !== tab || tab.rev !== rev || rows.length !== count) return
    if (rows.reduce((n, [html, src]) => n + html.length + (src?.length ?? 0), 0) <= 131072) {
      predicted = { tab, rev, from, rows }
    }
  }).catch(() => {
    // 推测性读取失败由实际进入视口时的常规请求重试。
  }).finally(() => { loadingPrediction = false })
}

/** 取块 HTML；期间切了标签就作废（否则旧标签的结果会盖到新标签上）。 */
async function fetchBlocks(from: number, count: number): Promise<string[]> {
  const id = docState.curId
  const tab = cur()
  const rev = tab?.rev
  if (tab && count <= 128) {
    // 直接使用未编辑文稿的原始 HTML 和源码，DOM 节点仍由每次挂载独立创建。
    if (viewportTab !== id || rev !== 0) templates.clear()
    if (predicted && (predicted.tab !== tab || predicted.rev !== rev)) predicted = undefined
    const keys = rev === 0 ? tab.blocks.slice(from, from + count).map(repeatedTemplate) : []
    const hits = keys.map(key => key && templates.get(key))
    const cached = hits.length === count && hits.every((row): row is ViewRow => !!row)
    const offset = predicted ? from - predicted.from : -1
    const ahead = predicted?.tab === tab && predicted.rev === rev && offset >= 0 && offset + count <= predicted.rows.length
      ? predicted.rows.slice(offset, offset + count) : undefined
    const recent = cached || ahead ? undefined : recentViews.get(tab, from, count)
    const rows = cached ? hits : ahead ?? recent ?? await invoke<ViewRow[]>('get_viewport', { tab: id, from, count })
    if (tab !== cur()) return []
    if (tab.rev === rev) {
      if (!cached && !recent) recentViews.set(tab, from, rows)
      if (viewportTab !== tab.id || viewportRev !== rev || viewportSource.size + rows.length > 128) viewportSource.clear()
      viewportTab = tab.id
      viewportRev = rev
      rows.forEach((row, k) => {
        const [html, src] = row
        if (src !== null) viewportSource.set(from + k, src)
        const key = keys[k]
        if (!cached && key && src !== null && html.length + src.length <= 16384 && templates.size < 96) {
          templates.set(key, row)
        }
      })
    }
    return rows.map(([html]) => html)
  }
  const htmls = await invoke<string[]>('get_blocks_html', { tab: id, from, count })
  if (id !== docState.curId) return []
  return htmls
}
