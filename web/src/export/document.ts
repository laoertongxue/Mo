import { formats, type ExportKind } from './panel'
import { lazyPanel } from '../ui/lazy-panel'
import { createExportPanel } from '../ui'
import { cur, docState, tid } from '../documents/session'
import { renderStats, reportFailure } from '../app/status'
import { rememberedPage } from '../page-setup'
import { stageDocumentHtml } from '../export-html'
import { invoke } from '@tauri-apps/api/core'
import { editorState, editTail } from '../editor/session'
import { makeExportStage, printHtml, elementToPngPages } from '../exporter'
import type { OutlineItem } from '../app/types'
import { content, scroller } from '../app/dom'
import { renderMath } from '../render-math'
import { renderDiagrams } from '../render-diagram'
import { resolveLocalImages, waitImages } from '../editor/media'
import { finalizeExportStage } from '../render-post'
import { rememberRecent } from '../documents/recent'

// --- M6.3 导出 ----------------------------------------------------------

export const exportPanel = lazyPanel(() => createExportPanel((kind) => void doExport(kind)))

export async function openExport() {
  exportPanel.get().show()
}

let exporting: ExportKind | null = null
let printing = false

export async function doExport(kind: ExportKind) {
  if (printing) return renderStats('正在打印，请稍候…')
  if (exporting) return renderStats('正在导出 ' + formats[exporting] + '，请稍候…')
  const t = cur()
  if (!t) return
  exporting = kind
  const label = formats[kind]
  const base = (docState.docPath || '未命名').replace(/\.(md|markdown|mdown|mkd)$/i, '')
  try {
    renderStats('正在导出 ' + label + '…')
    await editTail.get(t.id)
    const rev = t.rev
    const check = () => {
      if (cur() !== t || t.rev !== rev) throw new Error('文档已变化，请重新导出')
    }
    check()
    if (kind === 'html') {
      // 与打印/PDF 共用前端渲染台：KaTeX/Mermaid/高亮/本地图（data URL）与内联 CSS/字体一起落盘。
      const { stage, cleanup } = await preparePrintStage()
      try {
        const title = base.split(/[\\/]/).pop() || '未命名'
        const { paper, margin } = rememberedPage()
        const html = await stageDocumentHtml(stage, title, paper, margin)
        check()
        const p = await invoke<string | null>('export_html_file', {
          tab: tid(),
          defaultName: `${base}.html`,
          html,
        })
        if (!p) {
          renderStats('已取消导出 ' + label)
          return
        }
        renderStats(`已导出 HTML · ${p}`)
      } finally {
        cleanup()
      }
      return
    }
    if (kind === 'pdf') {
      await exportPdfDirect(check)
      return
    }
    if (kind === 'docx') {
      const p = await invoke<string | null>('export_docx_file', {
        tab: tid(),
        defaultName: `${base}.docx`,
      })
      if (!p) {
        renderStats('已取消导出 ' + label)
        return
      }
      renderStats(`已导出 Word · ${p}`)
      return
    }
    const pages = await exportDocumentPngPages()
    check()
    const p =
      pages.length > 1
        ? await invoke<string | null>('export_png_pages', { defaultName: `${base}.png`, pages })
        : await invoke<string | null>('export_png_file', { defaultName: `${base}.png`, bytes: pages[0] })
    if (!p) {
      renderStats('已取消导出 ' + label)
      return
    }
    renderStats(pages.length > 1 ? `已导出 ${pages.length} 张 PNG · ${p}` : `已导出 PNG · ${p}`)
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, '')
    reportFailure(`导出 ${label} 失败：${msg}`, {
      label: '再试一次',
      run: () => cur() === t ? void doExport(kind) : renderStats('请切回原文档再试'),
    })
  } finally {
    exporting = null
  }
}

/** 导出舞台逐块源码：一次取全文，按块 u16 偏移切；==高亮== 的 data-src 靠它保留。 */
async function exportBlockSources(count: number): Promise<(string | null)[]> {
  const text = await invoke<string>('get_document_text', { tab: tid() }).catch(() => '')
  const out: (string | null)[] = []
  for (let i = 0; i < count; i++) {
    const m = editorState.v.metaAt(i)
    if (!m || !text) {
      out.push(null)
      continue
    }
    const next = i + 1 < count ? editorState.v.metaAt(i + 1) : undefined
    out.push(text.slice(m.u16_start, next?.u16_start ?? text.length))
  }
  return out
}

export async function preparePrintStage(): Promise<{ stage: HTMLElement; cleanup: () => void }> {
  const owner = cur()
  const revision = owner?.rev
  const check = () => {
    if (!owner || cur() !== owner || owner.rev !== revision) throw new Error('文稿已变化，请重新导出')
  }
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: editorState.v.metaCount(),
  })
  check()
  const sources = await exportBlockSources(htmls.length)
  check()
  const stage = makeExportStage(htmls)
  stage.id = 'print-root'
  stage.style.cssText =
    'position:absolute;left:-30000px;top:0;width:min(calc(var(--md-col-w) + 32px),100%);padding:0;margin:0;background:var(--paper,#fff);color:var(--ink,#1f2328)'
  const title = (docState.docPath || '未命名').split(/[\\/]/).pop()?.replace(/\.md$/i, '') || '未命名'
  const head = document.createElement('header')
  head.className = 'pdf-head'
  head.textContent = title
  // 首段已经显示同名一级标题时，不再把文件名重复排在标题上方。
  const firstHeading = stage.querySelector(':scope > .blk:first-child > h1')
  if (firstHeading?.textContent?.trim() !== title) stage.prepend(head)
  const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() }).catch(() => [] as OutlineItem[])
  check()
  const scrollTop = scroller.scrollTop
  content.appendChild(stage)
  document.documentElement.dataset.printing = '1'
  const cleanup = () => {
    stage.remove()
    delete document.documentElement.dataset.printing
    if (owner && cur() === owner && owner.rev === revision) scroller.scrollTop = scrollTop
  }
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    check()
    await resolveLocalImages(stage)
    await waitImages(stage)
    check()
    // 与编辑器 onMount 同一顺序：先把公式/图表渲染完，再跑 ==高亮==/[[双链]]/[[toc]] 后处理；
    // 否则 `$a == b, c == d$` 会先被折成 mark（公式丢 `==`）、`$[[x]]$` 被转成双链（丢方括号）。
    finalizeExportStage(stage, { sources, toc: items })
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  } catch (e) {
    cleanup()
    throw e
  }
  return { stage, cleanup }
}

// WebKit 的原生打印可能在两个 flow-root 之间忽略 break-after。
// 短首段、短列表和短引用可与标题成组，长内容和媒体仍允许各自分页。
export function groupPrintHeadings(stage: HTMLElement) {
  const pairs: [HTMLElement, HTMLElement][] = []
  for (const block of stage.querySelectorAll<HTMLElement>(':scope > .blk')) {
    if (!block.firstElementChild?.matches('h1,h2,h3,h4,h5,h6')) continue
    const next = block.nextElementSibling
    if (!(next instanceof HTMLElement) || !next.matches('.blk') ||
        next.childElementCount !== 1 || !next.firstElementChild?.matches('p,ul,ol,blockquote') ||
        next.querySelector('img,svg,video,canvas') || block.offsetHeight + next.offsetHeight > 240) continue
    pairs.push([block, next])
  }
  for (const [heading, lead] of pairs) {
    const group = document.createElement('div')
    group.className = 'print-heading-group'
    heading.before(group)
    group.append(heading, lead)
  }
}

export async function printDocument(): Promise<boolean> {
  if (printing || (exporting && exporting !== 'pdf')) {
    renderStats('正在处理其他打印或导出任务')
    return false
  }
  const t = cur()
  if (!t) return false
  printing = true
  let cleanup: (() => void) | undefined
  const originalTitle = document.title
  let printTitle = ''
  try {
    renderStats('正在准备打印…')
    await editTail.get(t.id)
    const rev = t.rev
    const check = () => {
      if (cur() !== t || rev !== t.rev) throw new Error('文档已变化，请重新打印')
    }
    const { paper, margin } = rememberedPage()
    const os = await invoke<string>('app_platform')
    check()
    const prep = await preparePrintStage()
    cleanup = prep.cleanup
    check()
    if (os === 'macos') {
      printTitle = (t.path || '未命名').split(/[\\/]/).pop()?.replace(/\.(md|markdown|mdown|mkd)$/i, '') || '未命名'
      document.title = printTitle
      document.documentElement.dataset.nativePrint = '1'
      groupPrintHeadings(prep.stage)
      await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      check()
      if (!prep.stage.getClientRects().length || prep.stage.offsetHeight < 1) {
        throw new Error('打印页面为空，已停止打印')
      }
      const done = await invoke<boolean>('export_pdf_file', { tab: t.id, paper, margin })
      renderStats(done ? '系统已处理打印任务' : '未完成打印或 PDF 存储')
      return done
    }
    const title = (t.path || '未命名').split(/[\\/]/).pop()?.replace(/\.md$/i, '') || '未命名'
    const html = await stageDocumentHtml(prep.stage, title, paper, margin)
    check()
    printHtml(html)
    renderStats(`已请求打印 · ${paper} · 边距 ${margin}`)
    return true
  } catch (e) {
    reportFailure(`打印失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '再试一次',
      run: () => cur() === t ? void printDocument() : renderStats('请切回原文档再试'),
    })
    return false
  } finally {
    if (printTitle && document.title === printTitle) document.title = originalTitle
    delete document.documentElement.dataset.nativePrint
    cleanup?.()
    printing = false
  }
}

async function exportPdfDirect(check: () => void): Promise<void> {
  // macOS 的 WKWebView createPDF 不能按 @page 设纸张/边距：改走系统打印面板（选「存储为 PDF」），
  // 这样设置里的纸张与边距才真正生效；Windows/Linux 继续直接写文件。
  const os = await invoke<string>('app_platform').catch(() => '')
  check()
  if (os === 'macos') {
    // 在系统面板选择「存储为 PDF」。
    await printDocument()
    return
  }
  const { stage, cleanup } = await preparePrintStage()
  try {
    renderStats('正在生成 PDF…')
    const path = docState.docPath
    const base = (path || '未命名').replace(/\.(md|markdown|mdown|mkd)$/i, '')
    const title = base.split(/[\\/]/).pop() || '未命名'
    const { paper, margin } = rememberedPage()
    const html = await stageDocumentHtml(stage, title, paper, margin)
    check()
    const p = await invoke<string | null>('export_pdf_file', {
      tab: tid(),
      defaultName: `${base}.pdf`,
      html,
    })
    if (!p) {
      renderStats('已取消导出 PDF')
      return
    }
    renderStats(`已导出 PDF · ${p}`)
    rememberRecent(path)
  } finally {
    cleanup()
  }
}

async function exportDocumentPngPages(): Promise<Uint8Array[]> {
  const owner = cur()
  const revision = owner?.rev
  const check = () => {
    if (!owner || cur() !== owner || owner.rev !== revision) throw new Error('文稿已变化，请重新导出')
  }
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: editorState.v.metaCount(),
  })
  check()
  const sources = await exportBlockSources(htmls.length)
  check()
  const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() }).catch(() => [] as OutlineItem[])
  const stage = makeExportStage(htmls)
  check()
  content.appendChild(stage)
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    check()
    await resolveLocalImages(stage)
    await waitImages(stage)
    check()
    // PNG 之前漏了后处理；顺序与打印/编辑态一致：公式/图表先渲染，再 mark/双链/[[toc]]。
    finalizeExportStage(stage, { sources, toc: items })
    return await elementToPngPages(stage)
  } finally {
    stage.remove()
  }
}

export async function exportDocumentPng(): Promise<Uint8Array> {
  const pages = await exportDocumentPngPages()
  return pages[0] ?? new Uint8Array()
}
