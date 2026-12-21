import { paintFindMarks, nudgeFindClear } from './actions'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { createSearchPanel } from '../ui'
import { editorState, enqueueTabEdit } from './session'
import { srcMode } from '../app/dom'
import { tid, cur, docState, tabs } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
import type { SearchHit, EditOut } from '../app/types'
import { reportFailure, renderStats } from '../app/status'
import { applyEdit } from './patch'
import { syncSourceView } from './source'
import { activateBlock } from './activation'
import { visualStartOffset } from '../caret-entry'

export const searchState = {
  // --- M6.1 搜索 / M9.1 查找替换 ------------------------------------------

  /** 当前搜索的命中（全局 UTF-16 区间）。 */
  searchHits: [] as SearchHit[],
  /** 这些命中是哪个标签、哪一版文档搜出来的。对不上就丢掉重搜。 */
  searchBind: null as { tab: string; rev: number } | null,
  /** 当前命中的下标（-1 = 没选中）。 */
  searchCur: -1,
  findGen: 0,
}

export const searchPanel = createSearchPanel({
  onQuery: (q) => void runSearch(q),
  onClose: () => closeSearchPanel(),
  onPrev: () => void selectHit(searchState.searchCur - 1),
  onNext: () => void selectHit(searchState.searchCur + 1),
  onReplace: () => void replaceCurrent(),
  onReplaceAll: () => void replaceAll(),
})

/** 关闭查找面板：复位 nudgeFindClear 挪动的 top，并把焦点还给编辑器。 */
export function closeSearchPanel(): void {
  searchPanel.el.style.top = ''
  searchPanel.close()
  if (editorState.viewMode === 'source') srcMode.focus({ preventScroll: true })
  else proxy.ta.focus({ preventScroll: true })
}

export async function openSearch() {
  searchPanel.open()
  await runSearch(searchPanel.input.value)
}

/**
 * 搜索并填结果。
 *
 * `keepIndex`：重搜后要选中第几条（替换之后要停在"下一条"上）。
 */
async function runSearch(query: string, keepIndex = 0) {
  if (!query.trim()) {
    searchState.searchHits = []
    searchState.searchBind = null
    searchState.searchCur = -1
    searchPanel.setResults([], 0)
    paintFindMarks()
    return
  }
  const tab = tid()
  const rev = cur()?.rev ?? 0
  try {
    const flags = searchPanel.flags()
    const hits = await invoke<SearchHit[]>('search_document', {
      tab,
      query,
      limit: 2000,
      caseSensitive: flags.caseSensitive,
      wholeWord: flags.wholeWord,
      regex: flags.useRegex,
    })
    if (tab !== docState.curId || (cur()?.rev ?? 0) !== rev) return
    searchState.searchHits = hits
    searchState.searchBind = { tab, rev }
    searchState.searchCur = hits.length ? Math.min(keepIndex, hits.length - 1) : -1
    const rows = hits.map((h, i) => ({
      title: h.preview,
      detail: `行 ${h.line}`,
      onPick: () => void selectHit(i),
    }))
    if (hits.length >= 2000) {
      rows.push({
        title: '还有更多，只列出前 2000 条',
        detail: '',
        onPick: () => undefined,
      })
    }
    searchPanel.setResults(rows, hits.length)
    paintFindMarks()
    if (searchState.searchCur >= 0) {
      await jumpTo(
        searchState.searchHits[searchState.searchCur].block,
        searchState.searchHits[searchState.searchCur].u16_start,
        false,
      )
    }
    searchPanel.setCurrent(searchState.searchCur)
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, '')
    searchState.searchHits = []
    searchState.searchBind = null
    searchState.searchCur = -1
    searchPanel.setResults([], 0)
    paintFindMarks()
    if (msg.includes('表达式太慢')) reportFailure('表达式太慢，已停止')
    else if (msg.includes('正则无效')) reportFailure(msg)
    else reportFailure(`搜索失败：${msg}`)
  }
}

/** 选中第 i 条命中（循环），并把光标跳过去（**不抢焦点**，查找框里还要继续打字）。 */
async function selectHit(i: number) {
  if (searchState.searchHits.length === 0) return
  const n = searchState.searchHits.length
  searchState.searchCur = ((i % n) + n) % n
  searchPanel.setCurrent(searchState.searchCur)
  const h = searchState.searchHits[searchState.searchCur]
  await jumpTo(h.block, h.u16_start, false)
}

/**
 * 替换**当前**这一条命中，然后停在下一条上。
 *
 * 替换走的是**同一条 edit 路径**（全局 UTF-16 区间）→ 撤销/重做自动生效。
 */
async function replaceCurrent() {
  const tab = tid()
  const text = searchPanel.replaceInput.value
  const query = searchPanel.input.value
  const at = searchState.searchCur
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const t = tabs.find((x) => x.id === tab)
    if (!searchState.searchBind || searchState.searchBind.tab !== tab || searchState.searchBind.rev !== t?.rev) {
      searchState.searchHits = []
      searchState.searchBind = null
      if (tab === docState.curId) {
        await runSearch(query)
        renderStats('查找结果已过期，已按当前文档重新搜索')
      }
      return
    }
    const h = searchState.searchHits[at]
    if (!h) return
    if (h.u16_end <= h.u16_start) {
      renderStats('这条命中跨块空白（零宽），不替换')
      return
    }
    const out = await invoke<EditOut>('edit', {
      tab,
      start: h.u16_start,
      end: h.u16_end,
      text,
    })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId) await runSearch(query, at)
  })
  await editorState.lastEdit
}

/**
 * 替换**全部**命中。
 *
 * 从后往前替换 → 前面那些命中的偏移不受影响（编辑在后半段不影响前半段的偏移）。
 * 一次 edit 换完全部命中，撤销一步就能回来。
 */
async function replaceAll() {
  const query = searchPanel.input.value
  if (!query.trim()) return
  const text = searchPanel.replaceInput.value
  const tab = tid()
  const flags = searchPanel.flags()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    let hits: SearchHit[]
    try {
      hits = await invoke<SearchHit[]>('search_document', {
        tab,
        query,
        limit: 0,
        caseSensitive: flags.caseSensitive,
        wholeWord: flags.wholeWord,
        regex: flags.useRegex,
      })
    } catch (e) {
      renderStats(`替换失败：${String(e)}`)
      return
    }
    if (tab !== docState.curId) return
    const targets = hits.filter((h) => h.u16_end > h.u16_start).sort((a, b) => b.u16_start - a.u16_start)
    const fresh = await invoke<string>('get_document_text', { tab })
    let next = fresh
    for (const h of targets) {
      next = next.slice(0, h.u16_start) + text + next.slice(h.u16_end)
    }
    const out = await invoke<EditOut>('edit', { tab, start: 0, end: fresh.length, text: next })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (tab === docState.curId) await runSearch(query)
    renderStats(`已替换 ${targets.length} 处`)
    const note = document.getElementById('search-replace-note')
    if (note) note.textContent = `已替换 ${targets.length} 处，撤销一步可以全部还原`
  })
  await editorState.lastEdit
}

/** 跳到某个块的某个**全局** UTF-16 偏移。 */
export async function jumpTo(block: number, globalU16: number, focus = true) {
  await editorState.v.scrollToBlock(block)
  const src = await sourceOf(block)
  if (src === null) return
  const meta = editorState.v.metaAt(block)
  let local = meta ? Math.max(0, globalU16 - meta.u16_start) : 0
  // 大纲/块级跳转（globalU16=块起点）：落到可见内容起点，别停在 `## ` / `- ` / `> ` 前面，
  // 否则用户看着在标题开头，一打字或 IME 组字却插到标记前，直接破坏块结构。
  if (meta && local === 0 && globalU16 <= meta.u16_start) local = visualStartOffset(src, meta.kind)
  await activateBlock(block, src, local, focus)
  requestAnimationFrame(() => nudgeFindClear())
}
