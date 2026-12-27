import { searchVault, jumpTo, setOutline, openDoc, jumpToDocLine, reportFailure, pickNotesRoot } from './actions'
import { cancelVaultSearch } from './search'
import { createOutlinePanel } from '../ui'
import { createBacklinksPanel } from '../backlinks'
import { createMindmapView } from '../mindmap'
import { createPresentView } from '../present'
import { createLibrary } from '../library'
import { trashPanel } from '../documents/history'

// 侧栏/模式视图：在 main() 之前创建，避免 await 恢复时踩 TDZ（WebKit HMR 下曾报 backlinksPanel）。
export let refreshFileFilter: () => void
export const sidebarSearchEl = (() => {
  const el = document.createElement('div')
  el.id = 'sidebar-search'
  el.hidden = true
  el.innerHTML = `
    <div class="panel-title">书架文件</div>
    <input type="search" placeholder="输入标题、路径或正文关键词" aria-label="文件筛选和正文查找关键词" />
    <div class="panel-empty">输入即筛选书架标题和相对路径，按 Enter 查找整个笔记库正文。</div>
    <div id="file-filter-status" class="panel-empty"></div>
    <div id="file-filter-hits"></div>
    <div class="panel-title">笔记库正文</div>
    <button type="button" id="vault-search" class="panel-btn">在笔记库中查找正文</button>
    <div id="vault-status" class="panel-empty"></div>
    <div id="vault-hits"></div>
  `
  const input = el.querySelector('input')!
  const fileHits = el.querySelector<HTMLElement>('#file-filter-hits')!
  const paintFileFilter = () => {
    fileHits.replaceChildren()
    const q = input.value.trim()
    el.querySelector('#file-filter-status')!.textContent = q ? `书架标题和相对路径「${q}」` : ''
    if (!q) return
    const hits = library.match(q)
    if (!hits.length) {
      const empty = document.createElement('div')
      empty.className = 'panel-empty'
      empty.textContent = '没有匹配的文件。'
      fileHits.appendChild(empty)
      return
    }
    for (const note of hits) {
      const rel = library.relPathOf(note.path)
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'panel-btn'
      b.title = rel
      const base = note.title || rel.split(/[\\/]/).pop() || note.path
      b.textContent = rel && rel !== base ? `${base} · ${rel}` : base
      b.onclick = () => openShelfDoc(note.path)
      fileHits.appendChild(b)
    }
  }
  refreshFileFilter = paintFileFilter
  input.addEventListener('input', cancelVaultSearch)
  input.addEventListener('input', paintFileFilter)
  el.querySelector('#vault-search')?.addEventListener('click', () => void searchVault(input.value))
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.key !== 'Enter') return
    e.preventDefault()
    void searchVault(input.value)
  })
  return el
})()
export const outlinePanel = createOutlinePanel(
  (block) => void jumpTo(block, 0),
  () => setOutline(false),
)
export const backlinksPanel = createBacklinksPanel((path, line) => {
  void (async () => {
    await openDoc(path, true)
    if (line && line > 0) await jumpToDocLine(line)
  })()
})
export const mindmapView = createMindmapView()
export const presentView = createPresentView()
/** 书架/命令面板打开笔记：失败要明确提示，不能像点击没反应。 */
export function openShelfDoc(path: string): void {
  void openDoc(path, true).catch((e) => {
    reportFailure(`打不开：${String(e).replace(/^Error:\s*/, '')}`)
  })
}
export const library = createLibrary({
  onOpen: (path) => openShelfDoc(path),
  onPickRoot: () => void pickNotesRoot(),
  onTrash: () => trashPanel.get().show(),
})
