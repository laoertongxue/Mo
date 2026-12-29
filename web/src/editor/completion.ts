import { insertImage, moveTableInput, syncSourceView } from './actions'
import { blockMeta, eolOf } from './block-source'
import { proxy } from './instance'
import { createSlashMenu, detectSlash, filterSlashItems, type SlashCommand, type SlashMatch } from '../slash-menu'
import {
  createWikilinkMenu,
  type WikiItem,
  detectWikilink,
  filterWikiNotes,
  type WikiMatch,
  wikiInsertText,
} from '../wikilink-menu'
import { configState } from '../settings/preferences'
import { invoke } from '@tauri-apps/api/core'
import type { NoteScan, EditOut } from '../app/types'
import { editorState, enqueueTabEdit, srcModeOn } from './session'
import { readOnly } from './modes'
import { tid, docState } from '../documents/session'
import { KIND } from '../virtual'
import { tableCellStartAtIndex } from '../markup-edit'
import { insideInlineCode } from '../editor-context'
import { caretRect } from '../caret'
import { caretEl, content, scroller } from '../app/dom'
import { isEnterKey } from '../ime'
import { normalizeSource, normToRaw } from '../proxy'
import { applyEdit } from './patch'
import { diagrams, linkSelection } from '../writing'
import { askText } from '../ui/dialogs'
import { renderStats } from '../app/status'
import { rewrite, type BlockCommand } from '../paragraph'

/** 斜杠菜单：过滤段落命令并在光标旁弹出。 */
export const slashMenu = createSlashMenu((cmd, match) => {
  void applySlashCommand(cmd, match)
}, watchSlashCaret)

// 预编辑、空稿和文末待输入段都由 drawCaret 定位，无需从块表猜版心。
function slashAnchor() {
  const caret = caretEl.getBoundingClientRect()
  return caret.height ? caret : proxy.ta.getBoundingClientRect()
}

function watchSlashCaret(place: (rect: DOMRect) => void) {
  // 编辑回包后光标可能要等虚拟块挂载才更新。只在菜单打开期间跟踪。
  const update = () => place(slashAnchor())
  const caret = new MutationObserver(update)
  caret.observe(caretEl, { attributes: true, attributeFilter: ['style'] })
  const layout = new ResizeObserver(update)
  layout.observe(scroller)
  layout.observe(content)
  scroller.addEventListener('scroll', update, { passive: true })
  // 空稿首笔回包前仍处于 wholeDoc，普通方向键会先被整篇选区处理。
  const emptyKey = (e: KeyboardEvent) => {
    if (!editorState.wholeDoc || editorState.v.metaCount() || e.metaKey || e.ctrlKey || e.altKey ||
        proxy.ime.isComposing || isEnterKey(e)) return
    if (handleSlashKey(e)) e.stopImmediatePropagation()
  }
  proxy.ta.addEventListener('keydown', emptyKey, true)
  return () => {
    caret.disconnect()
    layout.disconnect()
    scroller.removeEventListener('scroll', update)
    proxy.ta.removeEventListener('keydown', emptyKey, true)
  }
}

export const completion = {
  /** `[[` 双链补全。 */
  wikiNotesCache: [] as WikiItem[],
  wikiNotesAt: 0,
  wikiRoot: '',
  wikiGen: 0,
  menuGen: 0,
}
export const wikilinkMenu = createWikilinkMenu((item, match) => {
  void applyWikilink(item, match)
})

export function invalidateWikiNotes(root: string) {
  completion.wikiGen++
  completion.wikiNotesCache = []
  completion.wikiNotesAt = 0
  if (completion.wikiRoot !== root) {
    completion.wikiRoot = root
    completion.menuGen++
    wikilinkMenu.hide()
  }
}

export async function ensureWikiNotes(throwOnFailure = false): Promise<WikiItem[]> {
  const root = configState.settings.notes_root
  if (completion.wikiRoot !== root) invalidateWikiNotes(root)
  if (!root) return []
  const now = Date.now()
  if (completion.wikiNotesCache.length > 0 && now - completion.wikiNotesAt < 8000) return completion.wikiNotesCache
  const gen = ++completion.wikiGen
  const current = () => gen === completion.wikiGen && root === configState.settings.notes_root
  try {
    const scan = await invoke<NoteScan>('list_notes', { expectedRoot: root })
    if (!current()) return []
    const notes = scan?.notes ?? []
    completion.wikiNotesCache = notes.map((n) => ({
      title: n.title || n.path.split(/[\\/]/).pop()?.replace(/\.md$/i, '') || n.path,
      path: n.path,
      hint: n.path.split(/[\\/]/).slice(-2).join('/'),
    }))
    completion.wikiNotesAt = now
  } catch (error) {
    if (!current()) return []
    completion.wikiNotesCache = []
    if (throwOnFailure) throw error
  }
  return completion.wikiNotesCache
}

export async function refreshWikilinkMenu(normSrc: string, normCaret: number): Promise<void> {
  const root = configState.settings.notes_root
  if (completion.wikiRoot !== root) invalidateWikiNotes(root)
  const menuGen = ++completion.menuGen
  if (editorState.viewMode === 'source' || readOnly || proxy.ime.isComposing || slashMenu.open) {
    wikilinkMenu.hide()
    return
  }
  // 代码块/行内代码里的 `[[` 是代码，不是双链补全。
  const curMeta = editorState.activeBlock >= 0 ? blockMeta(tid(), editorState.activeBlock) : undefined
  if ((curMeta && (curMeta.kind === KIND.CODE || curMeta.kind === KIND.HTML)) || insideInlineCode(normSrc, normCaret)) {
    wikilinkMenu.hide()
    return
  }
  const match = detectWikilink(normSrc, normCaret)
  if (!match) {
    wikilinkMenu.hide()
    return
  }
  const tab = tid()
  const block = editorState.activeBlock
  const pending = ensureWikiNotes()
  const gen = completion.wikiGen
  const notes = await pending
  if (menuGen !== completion.menuGen || gen !== completion.wikiGen || root !== configState.settings.notes_root) return
  if (tab !== tid() || block !== editorState.activeBlock) return
  const items = filterWikiNotes(notes, match.query)
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  const rect = blk ? caretRect(blk, editorState.activeRaw, editorState.caretRaw) : null
  const anchor = rect
    ? { left: rect.left, top: rect.top, height: rect.height || 16 }
    : (() => {
        const host = scroller.getBoundingClientRect()
        return { left: host.left + 48, top: host.top + 48, height: 20 }
      })()
  wikilinkMenu.show(anchor, match, items)
}

export function handleWikilinkKey(e: KeyboardEvent): boolean {
  if (!wikilinkMenu.open) return false
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    wikilinkMenu.move(1)
    return true
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    wikilinkMenu.move(-1)
    return true
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault()
    const match = wikilinkMenu.match
    if (!match) return true
    const item = wikilinkMenu.current()
    if (item) void applyWikilink(item, match)
    else {
      const title = match.query.trim() || '未命名'
      void applyWikilink({ title, path: '' }, match)
    }
    return true
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    wikilinkMenu.hide()
    return true
  }
  return false
}

async function applyWikilink(item: WikiItem, match: WikiMatch): Promise<void> {
  wikilinkMenu.hide()
  if (editorState.viewMode === 'source') return
  // 先捕获目标：await/入队期间切标签不能把补全写进新标签。
  const tab = tid()
  const block = editorState.activeBlock
  const whole = editorState.wholeDoc
  const text = wikiInsertText(item.title)
  await editorState.lastEdit
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const local = block >= 0 && !whole
    if (tab !== docState.curId || block !== editorState.activeBlock) return
    const src = local ? editorState.activeRaw : await invoke<string>('get_document_text', { tab })
    if (readOnly || tab !== docState.curId || block !== editorState.activeBlock || whole !== editorState.wholeDoc) return
    const meta = local ? blockMeta(tab, block) : null
    if (local && !meta) return
    const norm = normalizeSource(src)
    const caret = match.start + 2 + match.query.length
    const live = detectWikilink(norm, caret)
    if (!live || live.start !== match.start || live.query !== match.query) return
    const base = meta?.u16_start ?? 0
    const start = base + normToRaw(src, match.start)
    const end = base + normToRaw(src, caret + (norm.startsWith(']]', caret) ? 2 : 0))
    const out = await invoke<EditOut>('edit', { tab, start, end, text })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await editorState.lastEdit
}

let dismissed: { edit: Promise<void> | null; match: SlashMatch } | undefined

export function refreshSlashMenu(normSrc: string, normCaret: number): void {
  if (editorState.viewMode === 'source' || readOnly || proxy.ime.isComposing ||
      proxy.ta.selectionStart !== proxy.ta.selectionEnd) {
    slashMenu.hide()
    return
  }
  // 连续键入时，上一笔的回包不能覆盖代理框里更新的关键词。
  if (normSrc !== proxy.ta.value) return
  // 代码块/行内代码里的 `/` 不弹斜杠菜单，避免吞掉 Enter。
  const curMeta = editorState.activeBlock >= 0 ? blockMeta(tid(), editorState.activeBlock) : undefined
  if ((curMeta && (curMeta.kind === KIND.CODE || curMeta.kind === KIND.HTML)) || insideInlineCode(normSrc, normCaret)) {
    slashMenu.hide()
    return
  }
  const match = detectSlash(normSrc, normCaret)
  if (dismissed && dismissed.edit === editorState.lastEdit && dismissed.match.start === match?.start &&
      dismissed.match.query === match.query) return
  dismissed = undefined
  if (!match) {
    slashMenu.hide()
    return
  }
  wikilinkMenu.hide()
  slashMenu.show(slashAnchor(), match, filterSlashItems(match.query))
}

export function handleSlashKey(e: KeyboardEvent): boolean {
  if (!slashMenu.open) return false
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    slashMenu.move(1)
    return true
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    slashMenu.move(-1)
    return true
  }
  if (isEnterKey(e) || e.key === 'Tab') {
    const item = slashMenu.current()
    const match = slashMenu.match
    if (item && match) {
      e.preventDefault()
      void applySlashCommand(item.cmd, match)
      return true
    }
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    if (slashMenu.match) dismissed = { edit: editorState.lastEdit, match: slashMenu.match }
    slashMenu.hide()
    return true
  }
  return false
}

// 打开文件选择器或链接输入框时保留查询，取消不写入也不增加撤销帧。
async function chooseSlashContent(cmd: 'image' | 'link', valid: () => boolean): Promise<string | null> {
  if (cmd === 'link') {
    const url = await askText('链接地址', 'https://', '下一步')
    if (!valid() || !url) return null
    const label = await askText('链接文字', url, '插入')
    if (!label) return null
    const markup = linkSelection(label, url)
    if (!markup) renderStats('请输入有效的 HTTP 或 HTTPS 地址和链接文字')
    return markup
  }
  const file = await new Promise<File | undefined>(resolve => {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/*'
    picker.onchange = () => resolve(picker.files?.[0])
    picker.oncancel = () => resolve(undefined)
    picker.click()
  })
  if (!file || !valid()) return null
  let result: string | null = null
  await insertImage(file, async markup => { result = markup })
  return result
}

export async function applySlashCommand(cmd: SlashCommand, match: SlashMatch): Promise<void> {
  slashMenu.hide()
  if (editorState.viewMode === 'source') return
  // 先捕获目标：await/入队期间切标签不能把模板写进新标签。
  const tab = tid()
  // 在空稿里紧接着 / 按回车，首笔编辑落地后第 0 块才存在。
  const empty = editorState.wholeDoc && editorState.v.metaCount() === 0
  const block = empty ? 0 : editorState.activeBlock
  const whole = !empty && editorState.wholeDoc
  // 斜杠触发时整行就是 `/query`：一次 edit 换成目标块模板。
  const diagram = diagrams.find((d) => d.cmd === cmd)
  if (readOnly || proxy.ime.isComposing || editorState.srcComposing) return
  const pending = editorState.lastEdit
  const visit = editorState.historyVisit
  const valid = () => !readOnly && !proxy.ime.isComposing && !editorState.srcComposing &&
    editorState.viewMode !== 'source' && tab === docState.curId && visit === editorState.historyVisit && pending === editorState.lastEdit
  const template = cmd === 'image' || cmd === 'link' ? await chooseSlashContent(cmd, valid)
    : cmd === 'toc' ? '[[toc]]' : diagram?.text ?? rewrite(cmd as BlockCommand, [''])
  if (template === null || (!template && (cmd === 'image' || cmd === 'link'))) return
  if (!valid()) return
  const replacement = (raw: string, norm: string, caret: number) => {
    const placeholder = !!diagram && !srcModeOn && !blockMeta(tab, block + 1) && caret === norm.length
    const suffix = placeholder ? '\n\n\u200b' : (diagram || cmd === 'toc' || cmd === 'table') && norm.slice(caret).trim() ? '\n\n' : ''
    return { text: (template + suffix).replace(/\n/g, eolOf(raw)), placeholder }
  }
  if ((diagram || cmd === 'table') && blockMeta(tab, block)?.kind === KIND.TABLE) return
  // 整段只有斜杠命令时，下一键应立即属于新表格。沿用代理当前的输入队列，
  // 不能让回车和第一格之间的按键继续改写 /表格，或与模板同时覆盖原文。
  if (cmd === 'table' && !whole && match.start === 0 && proxy.ta.value === '/' + match.query) {
    const first = tableCellStartAtIndex(template, 0, 0)
    if (first !== null) {
      proxy.setValue(template, first)
      moveTableInput(template, first, true)
      dismissed = { edit: editorState.lastEdit, match }
      proxy.ta.focus({ preventScroll: true })
      return
    }
  }
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (tab !== docState.curId || block !== editorState.activeBlock) return
    if (readOnly || editorState.viewMode === 'source' || whole !== editorState.wholeDoc) return
    if (cmd === 'toc') {
      const raw = await invoke<string>('get_document_text', { tab })
      if (raw.includes('[[toc]]')) return renderStats('这篇已经有目录')
      if (readOnly || tab !== docState.curId || visit !== editorState.historyVisit) return
    }
    if (block >= 0 && !whole) {
      const meta = blockMeta(tab, block)
      if (!meta) return
      const src = editorState.activeRaw
      const norm = normalizeSource(src)
      const caret = Math.min(norm.length, match.start + 1 + match.query.length)
      const m = detectSlash(norm, caret) ?? match
      const start = meta.u16_start + normToRaw(src, m.start)
      const end = meta.u16_start + normToRaw(src, m.start + 1 + m.query.length)
      if (norm.slice(m.start, caret) !== '/' + match.query) return
      const out = await invoke<EditOut>('edit', { tab, start, end, ...replacement(src, norm, caret) })
      if (cmd === 'table') out.caret_u16 = tableCellStartAtIndex(out.caret_source, 0, 0) ?? out.caret_u16
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    } else {
      const full = await invoke<string>('get_document_text', { tab })
      const norm = normalizeSource(full)
      const caret = Math.min(norm.length, match.start + 1 + match.query.length)
      const m = detectSlash(norm, caret) ?? detectSlash(norm, norm.length) ?? match
      const start = normToRaw(full, m.start)
      const end = normToRaw(full, m.start + 1 + m.query.length)
      if (norm.slice(m.start, caret) !== '/' + match.query) return
      const out = await invoke<EditOut>('edit', { tab, start, end, ...replacement(full, norm, caret) })
      if (cmd === 'table') out.caret_u16 = tableCellStartAtIndex(out.caret_source, 0, 0) ?? out.caret_u16
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    }
  })
  dismissed = { edit: editorState.lastEdit, match }
  await editorState.lastEdit
  if (tab === docState.curId) proxy.ta.focus({ preventScroll: true })
}
