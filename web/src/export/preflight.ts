import { invoke } from '@tauri-apps/api/core'
import { cur } from '../documents/session'
import { editTail, editorState } from '../editor/session'
import { renderMath } from '../render-math'
import { renderDiagrams } from '../render-diagram'
import { content } from '../app/dom'
import { resolveLocalImages, waitImages, type ImagePair } from '../editor/media'
import { mountMarkup } from '../image-policy'
import { rememberedPage } from '../page-setup'
import { ContentReview, printableWidth } from './review-content'
import type { ExportKind } from './panel'

export type Issue = { block: number; message: string; heading?: string; wordOnly?: boolean; note?: boolean; pair?: ImagePair }
export type Review = { images: number; external: number; networkLinks: number; math: number; diagrams: number; issues: Issue[] }

export function invalidObjects(stage: HTMLElement): Issue[] {
  const errors: Issue[] = []
  for (const el of stage.querySelectorAll<HTMLElement>(
    '.md-mermaid-error, .katex-error, [title^="公式排版失败"], .img-fail, [data-external-blocked], img',
  )) {
    const block = Number(el.closest<HTMLElement>('.blk')?.dataset.index ?? 0)
    let message: string
    if (el instanceof HTMLImageElement) {
      if (el.complete && el.naturalWidth) continue
      message = '图片未能加载 · ' + (el.alt || el.dataset.rel || '未命名图片').slice(0, 90)
    } else if (el.classList.contains('md-mermaid-error')) {
      message = el.querySelector('.md-mermaid-error-msg')?.textContent || '图表无法显示'
    } else if (el.classList.contains('img-fail') || el.hasAttribute('data-external-blocked')) {
      message = el.textContent || '图片打不开'
    } else message = '公式无法排版，请检查括号和命令'
    errors.push({ block, message })
  }
  return errors
}

export function issueText(issue: Issue) {
  const line = editorState.v.metaAt(issue.block)?.start_line
  return (issue.heading ? issue.heading + ' · ' : '') + (line ? '第 ' + line + ' 行 · ' : '') + issue.message
}

export class ExportIssue extends Error {
  constructor(readonly issue: Issue) { super(issueText(issue)) }
}

export function requireCompleteObjects(stage: HTMLElement) {
  const first = invalidObjects(stage)[0]
  if (first) throw new ExportIssue(first)
}

// 按块核对全文，只有图片、公式、图表和需要测量的表格挂入独立区域。
export async function inspectDocument(current: () => boolean, word = false, firstIssue?: (item: Issue) => void): Promise<Review> {
  const tab = cur()
  if (!tab) throw Error('请先打开文稿')
  const { id, rev, path } = tab
  const check = () => {
    if (!current() || cur() !== tab || rev !== tab.rev || tab.path !== path || editTail.has(id))
      throw Error('文稿已变化，请重新检查')
  }
  const entries = await invoke<[number, string][]>('export_object_blocks', { tab: id, review: !word })
  check()
  const report: Review = { images: 0, external: 0, networkLinks: 0, math: 0, diagrams: 0, issues: [] }
  const review = word ? null : new ContentReview()
  let previewBudget = 32 * 1024 * 1024
  const { paper, margin } = rememberedPage()
  const width = printableWidth(paper, margin)
  const stage = document.createElement('div')
  stage.className = 'md-export-stage'
  stage.style.cssText = 'position:absolute;left:-50000px;top:0;width:' + width + 'px;pointer-events:none'
  stage.setAttribute('aria-hidden','true')
  content.append(stage)
  try {
    let deadline = performance.now() + 12
    for (const [block, markup] of entries) {
      // 大量表格、链接或短段落时让出事件循环，关面板后不继续排版。
      if (performance.now() >= deadline) {
        await new Promise(resolve => setTimeout(resolve, 0))
        deadline = performance.now() + 12
      }
      check()
      const part = document.createElement('div')
      part.className = 'blk md-export-stage'
      part.dataset.index = String(block)
      mountMarkup(part, markup, true)
      if (part.querySelector('table,img,code.language-mermaid,[data-math-style],.md-math,.md-math-display'))
        stage.replaceChildren(part)
      review?.inspect(part, block, width)
      const diagrams = part.querySelectorAll('code.language-mermaid').length
      report.diagrams += diagrams
      const imgs = part.querySelectorAll<HTMLImageElement>('img,[data-external-blocked]')
      report.images += imgs.length
      let order = report.images - imgs.length
      for (const image of imgs) {
        const src = image.getAttribute('src') ?? ''
        if (image.hasAttribute('data-external-blocked') || /^(?:https?:)?\/\//i.test(src)) report.external++
        order++
        if (order > 20 || !/\.(?:png|jpe?g)$/i.test(src) || /^(?:data:|https?:|\/)/i.test(src)) {
          report.issues.push({block, wordOnly:true, message: 'Word · 第 ' + order + ' 张图需要本地 PNG/JPEG，最多 20 张'})
        }
      }
      if (diagrams || part.querySelector('.footnote-ref,.markdown-alert')) {
        report.issues.push({block, note:true, message:'Word 将简化此处的图表、脚注或提示框'})
      }
      if (word && !imgs.length) continue
      let pair: ImagePair | undefined
      try {
        if (!word) {
          await renderMath(part)
          report.math += part.querySelectorAll('.katex,.katex-error').length
          if (diagrams) await renderDiagrams(part, current)
        }
        check()
        if (imgs.length) {
          await resolveLocalImages(part, undefined, word || previewBudget <= 0 ? undefined : images => {
            const size = images[0].size + images[1].size
            if (size <= previewBudget) {
              pair = images
              previewBudget -= size
            }
          })
          await waitImages(part)
        }
        for (const image of part.querySelectorAll('img')) {
          if (Number(image.dataset.fileBytes) > 8_000_000)
            report.issues.push({block, wordOnly:true, message:'Word · 图片超过单张 8 MB 限制，请缩小后重试'})
        }
        report.issues.push(...invalidObjects(part))
      } catch (e) {
        check()
        report.issues.push({block, message:String(e).replace(/^Error: /,''), pair})
      }
      const first = report.issues[0] ?? review?.firstNote
      if (first && firstIssue) {
        check()
        firstIssue(first)
        firstIssue = undefined
      }
    }
    if (review) {
      await review.finish(report.issues, async links => {
        check()
        return invoke<(boolean | null)[]>('check_export_links', { tab: id, links })
      })
      report.networkLinks = review.network
    }
    check()
    return report
  } finally { stage.remove() }
}

export function blockingIssue(report: Review, kind: ExportKind) {
  return report.issues.find(item => !item.note && (!item.wordOnly || kind === 'docx'))
}
