import { copyMarkup } from './color-glyphs'
import { readBlockWindow } from './block-window'
import { copyCellRange, clearCopiedCells } from './table-input'
import { standaloneImage } from './image-layout'
import { insertImage } from './actions'
import { queueTyping, typingState } from './typing'
import { selection, editorState, enqueueTabEdit } from './session'
import { eolOf, blockMeta } from './block-source'
import { proxy } from './instance'
import { renderStats, reportFailure } from '../app/status'
import { stripPlaceholderZwsp, roughPlain } from '../text-out'
import { sourceToDom } from '../caret'
import { srcMode } from '../app/dom'
import { spanOrdered } from '../editor-context'
import { invoke } from '@tauri-apps/api/core'
import { cur, tid } from '../documents/session'
import { normToRaw, normalizeSource } from '../proxy'
import { hasEditorSelection, editingSource } from './focus'
import { replaceSpan } from './replace-selection'
import { sourceState, syncSourceView, readSourceText, replaceSourceRange } from './source'
import type { EditOut } from '../app/types'
import { applyEdit } from './patch'
import { readOnly } from './modes'
import { linkSelection } from '../writing'
import { smallSelection } from './selection-tools'
import { MAX_HTML, htmlToMarkdown } from '../paste-html'

/** 写剪贴板：剪贴板 API 在窗口失焦 / 没授权时会失败 → 退回老办法。 */
async function writeClipboardText(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    renderStats(done)
  } catch (e) {
    if (legacyCopy(text)) renderStats(done)
    else reportFailure(`复制失败：${String(e)}`, { label: '再试一次', run: () => void writeClipboardText(text, done) })
  }
}

async function writeClipboardRich(plain: string, html: string, done: string): Promise<boolean> {
  const text = stripPlaceholderZwsp(plain)
  const markup = stripPlaceholderZwsp(html)
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([markup], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      }),
    ])
    renderStats(done)
    return true
  } catch (e) {
    if (legacyCopy(text)) {
      renderStats(done)
      return true
    }
    reportFailure(`复制失败：${String(e)}`, {
      label: '再试一次',
      run: () => void writeClipboardRich(text, markup, done),
    })
    return false
  }
}

/** 老办法复制：临时 textarea + execCommand（剪贴板 API 不可用时的退路）。 */
function legacyCopy(text: string): boolean {
  const previous = document.activeElement
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
  return ok
}

/**
 * HTML → 纯文本（块级元素补换行）。
 *
 * `DOMParser` 出来的文档没有布局，`innerText` 不可用，只能自己走一遍。
 */
function htmlToText(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const out: string[] = []
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      out.push(n.nodeValue ?? '')
      return
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return
    const tag = (n as HTMLElement).tagName
    const block = /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE|PRE|TR|TABLE|HR|SECTION|ARTICLE)$/.test(tag)
    if (block) out.push('\n')
    n.childNodes.forEach(walk)
    if (block || tag === 'BR') out.push('\n')
  }
  walk(body)
  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

type Copied = { plain: string; html: string; markdown: string }

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
}

function fragmentOf(el: HTMLElement, src: string, s: number, e: number): { plain: string; html: string } | null {
  const a = sourceToDom(el, src, s)
  const b = sourceToDom(el, src, e)
  if (!a || !b) return null
  const range = document.createRange()
  try {
    range.setStart(a.node, a.off)
    range.setEnd(b.node, b.off)
  } catch {
    return null
  }
  const box = document.createElement('div')
  box.appendChild(range.cloneContents())
  return { plain: box.innerText, html: copyMarkup(box) }
}

export async function gatherCopy(): Promise<Copied> {
  if (document.activeElement === srcMode) {
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    const pages = srcMode.pages
    const range = pages?.active ? pages.selection() : undefined
    const slice = stripPlaceholderZwsp(range && pages?.page
      ? normalizeSource(await pages.read(range.start === range.end ? 0 : range.start,
          range.start === range.end ? pages.page.extent : range.end))
      : a === b ? srcMode.value : srcMode.value.slice(Math.min(a, b), Math.max(a, b)))
    return { plain: slice, html: `<pre>${escapeHtml(slice)}</pre>`, markdown: slice }
  }
  const cells = copyCellRange()
  if (cells) return cells
  const ord = spanOrdered(selection.spanSel)
  if (ord && !(ord.b0 === ord.b1 && ord.r0 === ord.r1)) return gatherSpan(ord)
  if (editorState.wholeDoc) {
    const html = await invoke<string>('doc_html', { tab: tid() })
    const md = stripPlaceholderZwsp(await readSourceText(tid()))
    return { plain: stripPlaceholderZwsp(htmlToText(html)), html, markdown: md }
  }
  const a = proxy.ta.selectionStart ?? 0
  const b = proxy.ta.selectionEnd ?? a
  if (a !== b && editorState.activeBlock >= 0) {
    const s = normToRaw(editorState.activeRaw, Math.min(a, b))
    const e = normToRaw(editorState.activeRaw, Math.max(a, b))
    const md = stripPlaceholderZwsp(editorState.activeRaw.slice(s, e))
    const el = editorState.v?.nodeAt(editorState.activeBlock)
    const frag = el ? fragmentOf(el, editorState.activeRaw, s, e) : null
    const plain = stripPlaceholderZwsp(frag?.plain || roughPlain(md))
    return { plain, html: frag?.html || `<p>${escapeHtml(plain)}</p>`, markdown: md }
  }
  const md = stripPlaceholderZwsp(editorState.activeRaw)
  const el = editorState.v?.nodeAt(editorState.activeBlock)
  const plain = stripPlaceholderZwsp(el?.innerText || roughPlain(md))
  return { plain, html: (el && copyMarkup(el)) || `<p>${escapeHtml(plain)}</p>`, markdown: md }
}

async function gatherSpan(ord: { b0: number; r0: number; b1: number; r1: number }): Promise<Copied> {
  const tab = tid()
  const owner = cur(), rev = owner?.rev
  const {text, starts} = await readBlockWindow(tab, i => blockMeta(tab,i), ord.b0, ord.b1)
  if (cur() !== owner || owner?.rev !== rev) throw new Error('文稿已变化，已取消复制')
  const markdown = stripPlaceholderZwsp(text.slice(starts[0] + ord.r0, starts[ord.b1-ord.b0] + ord.r1))
  const plains: string[] = []
  const htmls: string[] = []
  for (let i = ord.b0; i <= ord.b1; i++) {
    const block = i - ord.b0
    const full = text.slice(starts[block], starts[block+1])
    const localS = i === ord.b0 ? ord.r0 : 0
    const localE = i === ord.b1 ? ord.r1 : full.length
    const slice = full.slice(localS, localE)
    const el = editorState.v.nodeAt(i)
    const frag = el ? fragmentOf(el, full, localS, localE) : null
    plains.push(stripPlaceholderZwsp(frag?.plain || roughPlain(slice)))
    htmls.push(frag?.html || `<p>${escapeHtml(roughPlain(slice))}</p>`)
  }
  return { plain: plains.join('\n'), html: htmls.join(''), markdown }
}

/** ⌘C：看见的字，并带上 text/html。 */
export async function copyRendered(): Promise<void> {
  const c = await gatherCopy()
  await writeClipboardRich(c.plain, c.html, `已复制 ${c.plain.length} 字符`)
}

/** ⌘⇧C / 复制为 Markdown：源码，先去掉占位零宽字符。 */
export async function copyMarkdown(): Promise<void> {
  const c = await gatherCopy()
  await writeClipboardText(c.markdown, `已复制 Markdown ${c.markdown.length} 字符`)
}

/** 复制为纯文本：选区 → 渲染后的文字；没选区 → 当前块；整篇选中 → 整篇。 */
export async function copyPlainText(): Promise<void> {
  const c = await gatherCopy()
  await writeClipboardText(c.plain, `已复制纯文本 ${c.plain.length} 字符`)
}

/** 复制为 HTML：剪贴板里带 `text/html`，粘到 Word / 邮件里是排好版的。 */
export async function copyHtml(): Promise<void> {
  const c = await gatherCopy()
  await writeClipboardRich(c.plain, c.html, `已复制 HTML ${c.html.length} 字符`)
}

export async function cutSelection(): Promise<void> {
  if (readOnly || proxy.ime.isComposing || editorState.srcComposing) return
  const cells = copyCellRange()
  if (cells) {
    if (await writeClipboardRich(cells.plain, cells.html, '已复制所选单元格')) clearCopiedCells(cells.range)
    return
  }
  if (!hasEditorSelection()) return
  const owner = cur()
  if (!owner) return
  const rev = owner.rev
  const input = document.activeElement === srcMode ? srcMode : proxy.ta
  const { selectionStart, selectionEnd, selectionDirection, value } = input
  const span = selection.spanSel
  const block = editorState.activeBlock
  const focus = document.activeElement
  const same = () => document.activeElement === focus && cur() === owner && owner.rev === rev && !readOnly &&
    editorState.activeBlock === block && span === selection.spanSel && !proxy.ime.isComposing &&
    !editorState.srcComposing && input.value === value && input.selectionStart === selectionStart &&
    input.selectionEnd === selectionEnd && input.selectionDirection === selectionDirection
  const data = await gatherCopy()
  if (!same() || (!data.plain && !data.html)) return
  if (!await writeClipboardRich(data.plain, data.html, '已复制选区')) return
  if (!same()) return renderStats('选区已变化，已复制并保留原文')
  await replaceEditorText('')
}

export async function replaceEditorText(text: string): Promise<void> {
  const ord = spanOrdered(selection.spanSel)
  if (ord && !(ord.b0 === ord.b1 && ord.r0 === ord.r1)) {
    await replaceSpan(text)
    await editorState.lastEdit
    return
  }
  if (editingSource() || document.activeElement === srcMode) {
    const tab = tid()
    if (srcMode.pages?.active) return replaceSourceRange(srcMode.pages.selection(), text)
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    const start = normToRaw(sourceState.srcRaw, Math.min(a, b))
    const end = normToRaw(sourceState.srcRaw, Math.max(a, b))
    editorState.lastEdit = enqueueTabEdit(tab, async () => {
      const out = await invoke<EditOut>('edit', {
        tab,
        start,
        end,
        text: text.replace(/\n/g, eolOf(sourceState.srcRaw)),
      })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    })
    await editorState.lastEdit
    return
  }
  if (editorState.atDocumentEnd || typingState.inputRun?.start === -1 ||
      (!editorState.wholeDoc && proxy.ta.selectionStart === proxy.ta.selectionEnd && standaloneImage(editorState.activeRaw))) {
    proxy.ta.setRangeText(text, proxy.ta.selectionStart, proxy.ta.selectionEnd, 'end')
    queueTyping(proxy.ta.value, performance.now(), 'paste', proxy.ta.selectionEnd)
    await editorState.lastEdit
    return
  }
  if (editorState.activeBlock < 0 && !editorState.wholeDoc) return
  const tab = tid()
  const index = editorState.activeBlock
  const raw = editorState.activeRaw
  const a = normToRaw(raw, proxy.ta.selectionStart ?? 0)
  const b = normToRaw(raw, proxy.ta.selectionEnd ?? a)
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (editorState.wholeDoc || index < 0) {
      const head = await invoke<{extent:number;crlf:boolean}>('source_page', {tab,at:0,rows:16})
      const out = await invoke<EditOut>('edit', {
        tab,
        start: 0,
        end: head.extent,
        text: text.replace(/\n/g, head.crlf ? '\r\n' : '\n'),
      })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
      return
    }
    const meta = blockMeta(tab, index)
    if (!meta) return
    const out = await invoke<EditOut>('edit', {
      tab,
      start: meta.u16_start + Math.min(a, b),
      end: meta.u16_start + Math.max(a, b),
      text: text.replace(/\n/g, eolOf(raw)),
    })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await editorState.lastEdit
}

export function pickImage(): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) void insertImage(f)
  }
  input.click()
}

export async function insertClipboard(html: string, plain: string): Promise<void> {
  if (readOnly || editorState.srcComposing || proxy.ime.isComposing) return
  const linked = linkSelection(smallSelection() ?? '', plain)
  if (linked) return replaceEditorText(linked)
  if (html.length > MAX_HTML) {
    reportFailure('HTML 超过 1 MB，已按纯文本粘贴')
    if (plain) await replaceEditorText(plain)
    return
  }
  if (html) {
    const md = htmlToMarkdown(html)
    if (md) {
      await replaceEditorText(md)
      return
    }
  }
  if (plain) await replaceEditorText(plain)
}
