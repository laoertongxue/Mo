import { askInApp } from '../ui/dialogs'
import { lazyPanel } from '../ui/lazy-panel'
import { drawCaret, paintFindMarks, nudgeFindClear, revealSourceOffset } from './actions'
import { sourceOf } from './block-source'
import { proxy } from './instance'
import { createSearchPanel } from '../ui'
import { editorState, enqueueTabEdit } from './session'
import { srcMode } from '../app/dom'
import { tid, cur, docState } from '../documents/session'
import { invoke } from '@tauri-apps/api/core'
import type { SearchHit, EditOut } from '../app/types'
import { reportFailure, renderStats } from '../app/status'
import { applyEdit } from './patch'
import { rawToNorm } from '../proxy'
import { sourceState, syncSourceView } from './source'
import { activateBlock } from './activation'
import { visualStartOffset } from '../caret-entry'

type Binding = { tab: string; rev: number; query: string }
let binding: Binding | null = null

export const searchState = {
  // --- M6.1 搜索 / M9.1 查找替换 ------------------------------------------

  /** 当前搜索的命中（全局 UTF-16 区间）。 */
  searchHits: [] as SearchHit[],
  /** 这些命中是哪个标签、哪一版文档搜出来的。对不上就丢掉重搜。 */
  get searchBind() { return binding },
  set searchBind(value: Binding | null) {
    binding = value
    // gotoTab 也通过清空绑定作废结果，包括尚在防抖或等待 IPC 的查询。
    if (!value) {
      queryVersion++
      search.current?.setResults([], 0)
    }
  },
  /** 当前命中的下标（-1 = 没选中）。 */
  searchCur: -1,
  findGen: 0,
}

// 同一文档版本也可能有多条并发查询。输入变化时就作废旧结果，覆盖防抖等待期。
let queryVersion = 0
function invalidateResults() {
  searchState.searchBind = null
  searchState.searchCur = -1
  if (searchState.searchHits.length) {
    searchState.searchHits = []
    paintFindMarks()
  }
}

const search = lazyPanel(() => createSearchPanel({
  onInvalidate: invalidateResults,
  onQuery: (q) => void runSearch(q),
  onClose: () => closeSearchPanel(),
  onPrev: () => void selectHit(searchState.searchCur - 1),
  onNext: () => void selectHit(searchState.searchCur + 1),
  onReplace: () => void replaceCurrent(),
  onReplaceAll: () => void replaceAll(),
}))

export { search as searchPanel }

/** 关闭查找面板：复位 nudgeFindClear 挪动的 top，并把焦点还给编辑器。 */
export function closeSearchPanel(): void {
  const searchPanel = search.current
  if (!searchPanel) return
  invalidateResults()
  searchPanel.el.style.top = ''
  searchPanel.close()
  if (editorState.viewMode === 'source' || (editorState.viewMode === 'split' && editorState.splitLastSource)) srcMode.focus({ preventScroll: true })
  else {
    // WebKit 会在首键把屏外代理框卷回可见区。先把框移到已挂载的命中，
    // 不能依赖下一次动画帧（窗口失焦时可能延后很久）。
    if (editorState.v.nodeAt(editorState.activeBlock) && !proxy.ime.isComposing) drawCaret()
    proxy.ta.focus({ preventScroll: true })
  }
}

export async function openSearch() {
  const searchPanel = search.get()
  searchPanel.open()
  await runSearch(searchPanel.input.value)
}

/**
 * 搜索并填结果。
 *
 * `keepIndex`：重搜后要选中第几条（替换之后要停在"下一条"上）。
 */
async function runSearch(query: string, keepIndex = 0) {
  const searchPanel = search.get()
  if (!searchPanel.visible || query !== searchPanel.input.value) return
  invalidateResults()
  const version = queryVersion
  if (!query.trim()) return
  const tab = tid()
  const rev = cur()?.rev ?? 0
  const stale = () => version !== queryVersion || tab !== docState.curId || (cur()?.rev ?? 0) !== rev
  try {
    const flags = searchPanel.flags()
    const hits = await invoke<SearchHit[]>('search_document', {
      tab,
      query,
      limit: 2001,
      caseSensitive: flags.caseSensitive,
      wholeWord: flags.wholeWord,
      regex: flags.useRegex,
    })
    if (stale()) return
    const truncated = hits.length > 2000
    if (truncated) hits.length = 2000
    searchState.searchHits = hits
    searchState.searchBind = { tab, rev, query }
    searchState.searchCur = hits.length ? Math.min(keepIndex, hits.length - 1) : -1
    const rows = hits.map((h, i) => ({
      title: h.preview,
      detail: `行 ${h.line}`,
      onPick: () => { if (!stale()) void selectHit(i) },
    }))
    if (truncated) {
      rows.push({
        title: '只列出前 2000 条，请缩小查找范围后再全部替换',
        detail: '',
        onPick: () => undefined,
      })
    }
    searchPanel.setResults(rows, hits.length, hits.length ? '' : '无匹配')
    if (searchState.searchCur >= 0) {
      await showHit(searchState.searchCur)
    }
    if (!stale()) {
      searchPanel.setCurrent(searchState.searchCur)
      paintFindMarks()
    }
  } catch (e) {
    if (stale()) return
    const msg = String(e).replace(/^Error:\s*/, '')
    searchState.searchHits = []
    searchState.searchBind = null
    searchState.searchCur = -1
    paintFindMarks()
    searchPanel.setResults([], 0, msg.includes('正则无效') ? '正则无效' : '查找失败')
    if (msg.includes('表达式太慢')) reportFailure('表达式太慢，已停止')
    else if (msg.includes('正则无效')) reportFailure(msg)
    else reportFailure(`搜索失败：${msg}`)
  }
}

function valid(b: Binding | null): b is Binding {
  return !!b && b === binding && b.tab === docState.curId && b.rev === cur()?.rev &&
    !!search.current?.visible && b.query === search.current.input.value
}

async function showHit(i: number) {
  const h = searchState.searchHits[i]
  const b = binding
  if (!h || !valid(b)) return
  if (editorState.viewMode !== 'wysiwyg') {
    if (srcMode.pages?.active) {
      await srcMode.pages.select(h.u16_start, h.u16_end)
      if (valid(b)) editorState.splitLastSource = true
      return
    }
    const start = rawToNorm(sourceState.srcRaw, h.u16_start)
    const end = rawToNorm(sourceState.srcRaw, h.u16_end)
    const focused = document.activeElement
    revealSourceOffset(start)
    srcMode.setSelectionRange(start, end)
    editorState.splitLastSource = true
    if (focused && focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    return
  }
  await jumpTo(h.block, h.u16_start, false, () => valid(b) && searchState.searchCur === i)
}

/** 选中第 i 条命中（循环），并把光标跳过去（**不抢焦点**，查找框里还要继续打字）。 */
async function selectHit(i: number) {
  if (!binding) return
  if (!valid(binding)) return runSearch(search.get().input.value)
  if (searchState.searchHits.length === 0) return
  const b = binding
  const n = searchState.searchHits.length
  searchState.searchCur = ((i % n) + n) % n
  search.get().setCurrent(searchState.searchCur)
  await showHit(searchState.searchCur)
  if (valid(b)) paintFindMarks()
}

/**
 * 替换**当前**这一条命中，然后停在下一条上。
 *
 * 替换走的是**同一条 edit 路径**（全局 UTF-16 区间）→ 撤销/重做自动生效。
 */
async function replaceCurrent() {
  const searchPanel = search.get()
  const tab = tid()
  const text = searchPanel.replaceInput.value
  const query = searchPanel.input.value
  const at = searchState.searchCur
  const bound = binding
  if (!bound) return
  if (!valid(bound)) return runSearch(query)
  const h = searchState.searchHits[at]
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (!valid(bound)) return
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
    if (binding === bound && tab === docState.curId) await runSearch(query, at)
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
  const searchPanel = search.get()
  const query = searchPanel.input.value
  if (!query.trim()) return
  const text = searchPanel.replaceInput.value
  const tab = tid()
  const bound = binding
  if (!bound) return
  if (!valid(bound)) return runSearch(query)
  const flags = searchPanel.flags()
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    if (!valid(bound)) return
    let hits: SearchHit[]
    try {
      hits = await invoke<SearchHit[]>('search_document', {
        tab,
        query,
        limit: 2001,
        caseSensitive: flags.caseSensitive,
        wholeWord: flags.wholeWord,
        regex: flags.useRegex,
      })
    } catch (e) {
      if (valid(bound)) renderStats(`替换失败：${String(e)}`)
      return
    }
    if (!valid(bound)) return
    if (hits.length > 2000) return renderStats('超过 2000 处，请缩小范围后再全部替换')
    const targets = hits.filter((h) => h.u16_end > h.u16_start).sort((a, b) => a.u16_start - b.u16_start)
    if (!targets.length) return renderStats('没有可以安全替换的匹配项')
    const fresh = await invoke<string>('get_document_text', { tab })
    if (!valid(bound)) return
    const action = text ? '替换' : '删除'
    const preview = targets.slice(0, 3).map(h => {
      const start = Math.max(h.u16_start - 16, 0)
      const end = Math.min(fresh.length, h.u16_end + 16)
      return '第 ' + h.line + ' 行　' + fresh.slice(start, end).slice(0, 64)
    }).join('\n')
    const message = '将' + action + ' ' + targets.length + ' 处' +
      (text ? '，新内容为“' + text.slice(0, 80) + '”' : '') + '。可一次撤销。\n\n' + preview
    if (!await askInApp(message, '确认' + action + ' ' + targets.length + ' 处')) return
    if (!valid(bound) || text !== searchPanel.replaceInput.value) return renderStats('文稿或条件已变化，请重新查找')
    let cursor = 0
    const parts: string[] = []
    for (const h of targets) {
      parts.push(fresh.slice(cursor, h.u16_start), text)
      cursor = h.u16_end
    }
    parts.push(fresh.slice(cursor))
    const next = parts.join('')
    if (next === fresh) return
    const out = await invoke<EditOut>('edit', { tab, start: 0, end: fresh.length, text: next, snapshotSource: fresh })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
    if (binding !== bound || tab !== docState.curId) return
    await runSearch(query)
    if (tab !== docState.curId || !searchPanel.visible || query !== searchPanel.input.value) return
    renderStats(`已替换 ${targets.length} 处`)
    const note = document.getElementById('search-replace-note')
    if (note) note.textContent = `已替换 ${targets.length} 处，撤销一步可以全部还原`
  })
  await editorState.lastEdit
}

/** 跳到某个块的某个**全局** UTF-16 偏移。 */
export async function jumpTo(block: number, globalU16: number, focus = true, current = () => true) {
  const tab = tid()
  const mode = editorState.viewMode
  const stale = () => tab !== docState.curId || mode !== editorState.viewMode || !current()
  // 查找框仍有焦点时必须先绑定目标段，再展示远处视口。否则 Esc 会作废
  // 尚在等待绘制的跳转，接下来的第一个字就会写进已经滚出屏幕的旧段。
  if (focus) {
    await editorState.v.scrollToBlock(block)
    if (stale()) return
  }
  const src = await sourceOf(block, tab)
  if (stale() || src === null) return
  const meta = editorState.v.metaAt(block)
  let local = meta ? Math.max(0, globalU16 - meta.u16_start) : 0
  // 大纲/块级跳转（globalU16=块起点）：落到可见内容起点，别停在 `## ` / `- ` / `> ` 前面，
  // 否则用户看着在标题开头，一打字或 IME 组字却插到标记前，直接破坏块结构。
  if (meta && local === 0 && globalU16 <= meta.u16_start) local = visualStartOffset(src, meta.kind)
  await activateBlock(block, src, local, focus, false, !focus)
  if (!focus) {
    if (stale() || editorState.activeBlock !== block) return
    const scrolling = editorState.v.scrollToBlock(block)
    await editorState.v.whenSettled()
    if (!stale() && editorState.activeBlock === block) drawCaret()
    await scrolling
    if (stale()) return
  }
  requestAnimationFrame(() => nudgeFindClear())
}
