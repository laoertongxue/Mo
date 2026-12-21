import { syncSourceView } from './actions'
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
import { editorState, enqueueTabEdit } from './session'
import { readOnly } from './modes'
import { tid, docState } from '../documents/session'
import { KIND } from '../virtual'
import { insideInlineCode } from '../editor-context'
import { caretRect } from '../caret'
import { scroller } from '../app/dom'
import { normalizeSource, normToRaw } from '../proxy'
import { applyEdit } from './patch'
import { diagrams } from '../writing'
import { rewrite, type BlockCommand } from '../paragraph'

/** 斜杠菜单：过滤段落命令并在光标旁弹出。 */
export const slashMenu = createSlashMenu((cmd, match) => {
  void applySlashCommand(cmd, match)
})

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

export async function ensureWikiNotes(): Promise<WikiItem[]> {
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
  } catch {
    if (!current()) return []
    completion.wikiNotesCache = []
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
  let srcRaw = editorState.activeRaw
  const text = wikiInsertText(item.title)
  await editorState.lastEdit
  if (tab === docState.curId && block === editorState.activeBlock) srcRaw = editorState.activeRaw
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (tab !== docState.curId || block !== editorState.activeBlock) return
    if (block >= 0 && !whole) {
      const meta = blockMeta(tab, block)
      if (!meta) return
      const src = srcRaw
      const norm = normalizeSource(src)
      const caret = Math.min(norm.length, match.start + 2 + match.query.length)
      const m = detectWikilink(norm, caret) ?? match
      const start = meta.u16_start + normToRaw(src, m.start)
      const end = meta.u16_start + normToRaw(src, m.start + 2 + m.query.length)
      const out = await invoke<EditOut>('edit', { tab, start, end, text })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    } else {
      const full = await invoke<string>('get_document_text', { tab })
      const norm = normalizeSource(full)
      const caret = Math.min(norm.length, match.start + 2 + match.query.length)
      const m = detectWikilink(norm, caret) ?? detectWikilink(norm, norm.length) ?? match
      const start = normToRaw(full, m.start)
      const end = normToRaw(full, m.start + 2 + m.query.length)
      const out = await invoke<EditOut>('edit', { tab, start, end, text })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    }
  })
  await editorState.lastEdit
}

export function refreshSlashMenu(normSrc: string, normCaret: number): void {
  if (editorState.viewMode === 'source' || readOnly || proxy.ime.isComposing) {
    slashMenu.hide()
    return
  }
  // 代码块/行内代码里的 `/` 不弹斜杠菜单，避免吞掉 Enter。
  const curMeta = editorState.activeBlock >= 0 ? blockMeta(tid(), editorState.activeBlock) : undefined
  if ((curMeta && (curMeta.kind === KIND.CODE || curMeta.kind === KIND.HTML)) || insideInlineCode(normSrc, normCaret)) {
    slashMenu.hide()
    return
  }
  const match = detectSlash(normSrc, normCaret)
  if (!match) {
    slashMenu.hide()
    return
  }
  wikilinkMenu.hide()
  const items = filterSlashItems(match.query)
  const blk = editorState.v?.nodeAt(editorState.activeBlock)
  const rect = blk ? caretRect(blk, editorState.activeRaw, editorState.caretRaw) : null
  if (!rect) {
    // 空文档：锚到编辑区中上部
    const host = scroller.getBoundingClientRect()
    slashMenu.show({ left: host.left + 48, top: host.top + 48, height: 20 }, match, items)
    return
  }
  slashMenu.show({ left: rect.left, top: rect.top, height: rect.height || 16 }, match, items)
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
  if (e.key === 'Enter' || e.key === 'Tab') {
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
    slashMenu.hide()
    return true
  }
  return false
}

export async function applySlashCommand(cmd: SlashCommand, match: SlashMatch): Promise<void> {
  slashMenu.hide()
  if (editorState.viewMode === 'source') return
  // 先捕获目标：await/入队期间切标签不能把模板写进新标签。
  const tab = tid()
  const block = editorState.activeBlock
  const whole = editorState.wholeDoc
  let srcRaw = editorState.activeRaw
  // 斜杠触发时整行就是 `/query`：一次 edit 换成目标块模板。
  const diagram = diagrams.find((d) => d.cmd === cmd)
  const template = diagram?.text ?? rewrite(cmd as BlockCommand, [''])
  if (readOnly || (diagram && blockMeta(tab, block)?.kind === KIND.TABLE)) return
  await editorState.lastEdit
  if (tab === docState.curId && block === editorState.activeBlock) srcRaw = editorState.activeRaw
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (tab !== docState.curId || block !== editorState.activeBlock) return
    if (block >= 0 && !whole) {
      const meta = blockMeta(tab, block)
      if (!meta) return
      const src = srcRaw
      const norm = normalizeSource(src)
      const caret = Math.min(norm.length, match.start + 1 + match.query.length)
      const m = detectSlash(norm, caret) ?? match
      const start = meta.u16_start + normToRaw(src, m.start)
      const end = meta.u16_start + normToRaw(src, m.start + 1 + m.query.length)
      if (norm.slice(m.start, caret) !== '/' + match.query) return
      const text = (template + (diagram && norm.slice(caret).trim() ? '\n\n' : '')).replace(/\n/g, eolOf(src))
      const out = await invoke<EditOut>('edit', { tab, start, end, text })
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
      const text = (template + (diagram && norm.slice(caret).trim() ? '\n\n' : '')).replace(/\n/g, eolOf(full))
      const out = await invoke<EditOut>('edit', { tab, start, end, text })
      applyEdit(out, false, tab)
      await syncSourceView(tab)
    }
  })
  await editorState.lastEdit
  if (tab === docState.curId) proxy.ta.focus({ preventScroll: true })
}
