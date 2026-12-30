import { hasEditorSelection } from '../editor/focus'
import { editorState, editTail } from '../editor/session'
import { renderStats, reportFailure } from '../app/status'
import { cur } from '../documents/session'
import { gatherCopy } from '../editor/clipboard'
import { tabTitle } from '../documents/lifecycle'
import { quoteCanvas, showWritingPreview, addPublicationActions } from '../writing-ui'
import { invoke } from '@tauri-apps/api/core'
import { stripPlaceholderZwsp } from '../text-out'
import { preparePrintStage } from './document'
import { stageDocumentHtml } from '../export-html'

export async function showCard() {
  if (!hasEditorSelection() || editorState.wholeDoc) return renderStats('请先选中一段正文')
  try {
    const t = cur()
    const text = (await gatherCopy()).plain.trim()
    if (!text || !t || cur() !== t) return
    const title = tabTitle(t).replace(/\.(?:md|markdown|mdown|mkd)$/i, '')
    const canvas = quoteCanvas(text, title)
    showWritingPreview('摘录卡 · 2×', canvas, async () => {
      try {
        const bytes = Array.from(
          Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), (ch) => ch.charCodeAt(0)),
        )
        const saved = await invoke<string | null>('export_png_file', { defaultName: title + '-摘录.png', bytes })
        if (saved) renderStats('摘录已保存 · ' + saved)
      } catch (e) {
        reportFailure('保存摘录失败 · ' + String(e))
      }
    })
  } catch (e) {
    renderStats(String(e))
  }
}

export async function phonePreview() {
  const t = cur()
  if (!t) return
  try {
    await editTail.get(t.id)
    if (t !== cur()) return
    const rev = t.rev
    renderStats('正在生成手机预览…')
    const markdown = stripPlaceholderZwsp(await invoke<string>('get_document_text', { tab: t.id }))
    if (cur() !== t || t.rev !== rev) return
    const { stage, cleanup } = await preparePrintStage(false)
    try {
      const html = await stageDocumentHtml(stage, tabTitle(t), 'A4', '16mm')
      if (t !== cur() || rev !== t?.rev) return renderStats('文档有变化，请重新预览')
      const frame = document.createElement('iframe')
      frame.setAttribute('sandbox', '')
      frame.title = '手机排版预览'
      frame.srcdoc = html
      showWritingPreview('手机预览 · 375 px', frame)
      addPublicationActions(frame, html, markdown, () => cur() === t && t.rev === rev && !editTail.has(t.id))
      renderStats('已生成当前版本预览')
    } finally {
      cleanup()
    }
  } catch (e) {
    reportFailure('预览失败 · ' + String(e))
  }
}
