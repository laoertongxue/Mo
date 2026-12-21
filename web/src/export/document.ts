import { createExportPanel } from '../ui'
import { docState, tid } from '../documents/session'
import { renderStats, reportFailure } from '../app/status'
import { rememberedPage } from '../page-setup'
import { stageDocumentHtml } from '../export-html'
import { invoke } from '@tauri-apps/api/core'
import { editorState } from '../editor/session'
import { makeExportStage, printHtml, elementToPngPages } from '../exporter'
import type { OutlineItem } from '../app/types'
import { content } from '../app/dom'
import { renderMath } from '../render-math'
import { renderDiagrams } from '../render-diagram'
import { resolveLocalImages, waitImages } from '../editor/media'
import { finalizeExportStage } from '../render-post'
import { rememberRecent } from '../documents/recent'

// --- M6.3 导出 ----------------------------------------------------------

export const exportPanel = createExportPanel((kind) => void doExport(kind))

export async function openExport() {
  exportPanel.show()
}

export async function doExport(kind: 'html' | 'pdf' | 'png' | 'docx') {
  const base = (docState.docPath || '未命名').replace(/\.md$/i, '')
  try {
    if (kind === 'html') {
      renderStats('正在导出 HTML…')
      // 与打印/PDF 共用前端渲染台：KaTeX/Mermaid/高亮/本地图（data URL）与内联 CSS/字体一起落盘。
      const { stage, cleanup } = await preparePrintStage()
      try {
        const title = base.split(/[\\/]/).pop() || '未命名'
        const { paper, margin } = rememberedPage()
        const html = await stageDocumentHtml(stage, title, paper, margin)
        const p = await invoke<string | null>('export_html_file', {
          tab: tid(),
          defaultName: `${base}.html`,
          html,
        })
        if (!p) {
          renderStats('已取消导出')
          return
        }
        renderStats(`已导出 HTML · ${p}`)
      } finally {
        cleanup()
      }
      return
    }
    if (kind === 'pdf') {
      await exportPdfDirect()
      return
    }
    if (kind === 'docx') {
      renderStats('正在导出…')
      const p = await invoke<string | null>('export_docx_file', {
        tab: tid(),
        defaultName: `${base}.docx`,
      })
      if (!p) {
        renderStats('已取消导出')
        return
      }
      renderStats(`已导出 Word · ${p}`)
      return
    }
    const pages = await exportDocumentPngPages()
    const p =
      pages.length > 1
        ? await invoke<string | null>('export_png_pages', { defaultName: `${base}.png`, pages })
        : await invoke<string | null>('export_png_file', { defaultName: `${base}.png`, bytes: pages[0] })
    if (!p) {
      renderStats('已取消导出')
      return
    }
    renderStats(pages.length > 1 ? `已导出 ${pages.length} 张 PNG · ${p}` : `已导出 PNG · ${p}`)
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, '')
    reportFailure(msg.includes('太长') ? msg : `导出失败：${msg}`, {
      label: '再试一次',
      run: () => void doExport(kind),
    })
  }
}

/**
 * 直接导出 PDF：把整篇摆到 `#content` 的打印舞台，切到浅色 + 打印布局，
 * 让 WebView2 的 PrintToPdf 直接写盘（不弹系统打印框）。路径由 Rust 决定：
 * 文档同目录同名 `.pdf`；未保存文档放「文档/墨/未命名-时间戳.pdf」。
 */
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
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: editorState.v.metaCount(),
  })
  const sources = await exportBlockSources(htmls.length)
  const stage = makeExportStage(htmls)
  stage.id = 'print-root'
  stage.style.cssText =
    'position:absolute;left:-30000px;top:0;width:min(calc(var(--md-col-w) + 32px),100%);padding:0;margin:0;background:var(--paper,#fff);color:var(--ink,#1f2328)'
  const title = (docState.docPath || '未命名').split(/[\\/]/).pop()?.replace(/\.md$/i, '') || '未命名'
  const head = document.createElement('header')
  head.className = 'pdf-head'
  head.textContent = title
  stage.prepend(head)
  const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() }).catch(() => [] as OutlineItem[])
  content.appendChild(stage)
  document.documentElement.dataset.printing = '1'
  const cleanup = () => {
    stage.remove()
    delete document.documentElement.dataset.printing
  }
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    await resolveLocalImages(stage)
    await waitImages(stage)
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

export async function printDocument(): Promise<void> {
  let cleanup: (() => void) | null = null
  try {
    renderStats('正在准备打印…')
    const { paper, margin } = rememberedPage()
    // 打印走前端已渲染的打印台：本地图转 data URL、公式 KaTeX、高亮与表格样式都在。
    const prep = await preparePrintStage()
    cleanup = prep.cleanup
    const title = (docState.docPath || '未命名').split(/[\\/]/).pop()?.replace(/\.md$/i, '') || '未命名'
    const html = await stageDocumentHtml(prep.stage, title, paper, margin)
    printHtml(html)
    // 打印对话框是异步的：稍后再拆掉离屏打印台（不能立刻 cleanup）。
    setTimeout(() => cleanup?.(), 2500)
    renderStats(`已打开打印对话框 · ${paper} · 边距 ${margin}`)
  } catch (e) {
    cleanup?.()
    reportFailure(`打印失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '再试一次',
      run: () => void printDocument(),
    })
  }
}

async function exportPdfDirect(): Promise<void> {
  // macOS 的 WKWebView createPDF 不能按 @page 设纸张/边距：改走系统打印面板（选「存储为 PDF」），
  // 这样设置里的纸张与边距才真正生效；Windows/Linux 继续直接写文件。
  const os = await invoke<string>('app_platform').catch(() => '')
  if (os === 'macos') {
    await printDocument()
    renderStats('macOS：在打印面板选「存储为 PDF」· 纸张与边距按设置生效')
    return
  }
  const { stage, cleanup } = await preparePrintStage()
  try {
    renderStats('正在生成 PDF…')
    const base = (docState.docPath || '未命名').replace(/\.md$/i, '')
    const title = base.split(/[\\/]/).pop() || '未命名'
    const { paper, margin } = rememberedPage()
    const p = await invoke<string | null>('export_pdf_file', {
      tab: tid(),
      defaultName: `${base}.pdf`,
      html: await stageDocumentHtml(stage, title, paper, margin),
    })
    if (!p) {
      renderStats('已取消导出')
      return
    }
    renderStats(`已导出 PDF · ${p.split(/[\\/]/).pop()}`)
    rememberRecent(docState.docPath)
  } catch (e) {
    reportFailure(`导出 PDF 失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '重试',
      run: () => void exportPdfDirect(),
    })
  } finally {
    cleanup()
  }
}

async function exportDocumentPngPages(): Promise<Uint8Array[]> {
  const htmls = await invoke<string[]>('get_blocks_html', {
    tab: tid(),
    from: 0,
    count: editorState.v.metaCount(),
  })
  const sources = await exportBlockSources(htmls.length)
  const items = await invoke<OutlineItem[]>('outline_document', { tab: tid() }).catch(() => [] as OutlineItem[])
  const stage = makeExportStage(htmls)
  content.appendChild(stage)
  try {
    await renderMath(stage)
    await renderDiagrams(stage)
    await resolveLocalImages(stage)
    await waitImages(stage)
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
