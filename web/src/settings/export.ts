import { group, hintEl, rowEl } from './controls'
import { pageSelect, papers, margins } from '../page-setup'

export function createExportSettings() {
  // ---- 导出 ----
  const gExport = group('快速导出')
  const exportSel = document.createElement('select')
  for (const [value, label] of [
    ['html', '网页（HTML）'],
    ['pdf', 'PDF 文档'],
    ['png', '长图（PNG）'],
  ]) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    exportSel.appendChild(o)
  }
  gExport.appendChild(rowEl('默认格式', hintEl('用于「更多 → 快速导出」。选择其他格式请使用「导出…」。'), exportSel))
  const gPage = group('打印与 PDF')
  const paperSel = pageSelect(papers)
  const marginSel = pageSelect(margins)
  const pageHelp = document.createElement('p')
  pageHelp.className = 'page-help'
  pageHelp.textContent = '纸张和页边距同时用于打印与 PDF。macOS 导出 PDF 走系统打印面板，请选择「存储为 PDF」。'
  gPage.append(rowEl('纸张大小', null, paperSel), rowEl('页边距', null, marginSel), pageHelp)

  return { gExport, gPage, exportSel, paperSel, marginSel }
}
