import { invoke } from '@tauri-apps/api/core'
import { openModal } from '../ui/modal'
import { historyRows } from '../writing'
import { proxy } from '../editor/instance'
import { editorState, editTail } from '../editor/session'
import { srcMode } from '../app/dom'
import { draftProtectedAt, renderStats } from '../app/status'
import { documentName } from '../document-title'
import { cur } from './session'
import { doSave, doSaveAs } from './save'

/** 在同一处核对文件、草稿和编辑器的内容，不把手工保存时间当成同步时间。 */
export async function showSaveInfo(compare = false) {
  const tab = cur()
  if (!tab || document.getElementById('save-info')) return
  await editTail.get(tab.id)
  if (cur() !== tab || editTail.has(tab.id)) return
  const rev = tab.rev, path = tab.path
  const current = () => cur() === tab && tab.rev === rev && tab.path === path && !editTail.has(tab.id)
  const back = document.createElement('div')
  back.className = 'modal-back'
  const box = document.createElement('section')
  box.className = 'modal-box'
  box.id = 'save-info'
  box.setAttribute('aria-label', '保存详情')
  const title = document.createElement('h2')
  title.textContent = documentName(tab)
  const list = document.createElement('dl')
  const row = (label: string, value: string) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = label
    dd.textContent = value
    list.append(dt, dd)
  }
  const time = (n: number) => new Date(n).toLocaleTimeString('zh-CN')
  const draft = draftProtectedAt.get(tab)
  row('文件位置', path || '尚未选择保存位置')
  row('编辑状态', tab.dirty ? '当前修改未写入文件' : path ? '与上次打开或保存的版本一致' : '新建空白稿')
  if (tab.savedAt && path) row('打开或保存', time(tab.savedAt))
  row('本机草稿', draft ? (tab.protectedRevision === rev ? '已保护本次修改' : '有较新修改待保护') + ' · ' + time(draft) :
    tab.dirty ? '尚未确认保护成功' : '没有待保护的修改')
  const detail = document.createElement('div')
  detail.setAttribute('role', 'status')
  const actions = document.createElement('div')
  actions.className = 'modal-actions'
  const close = () => {
    back.remove()
    dispose()
    if (cur() !== tab) return
    const source = editorState.viewMode === 'source' || (editorState.viewMode === 'split' && editorState.splitLastSource)
    const input = source ? srcMode : proxy.ta
    input.focus({preventScroll:true})
  }
  function action(label: string, run: () => void) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.onclick = run
    actions.append(b)
    return b
  }
  async function diff() {
    detail.textContent = '正在比对…'
    try {
      const [disk, local] = await invoke<[string, string]>('compare_saved_copy', { tab: tab!.id })
      if (!current()) throw Error('文稿已变化，请重新打开对比')
      if (disk === local) { detail.textContent = '与磁盘内容完全相同'; return }
      // 不把极端长行或几万行的差异整体塞进 DOM。
      const lines = historyRows(disk, local)
      const changes = lines.rows.filter(r => !r.same)
      detail.textContent = changes.length ? '磁盘与编辑器不同 · 显示前 ' + Math.min(changes.length, 60) + ' 条差异' : '换行符不同'
      for (const item of changes.slice(0, 60)) {
        for (const [side, i, text] of [['磁盘', item.old, lines.left], ['编辑器', item.now, lines.right]] as const) {
          if (i === undefined) continue
          const pre = document.createElement('pre')
          pre.textContent = side + ' · 第 ' + (i+1) + ' 行　' + text[i].slice(0, 300) + (text[i].length > 300 ? '…' : '')
          detail.append(pre)
        }
      }
    } catch (e) { detail.textContent = String(e) }
  }
  if (path) action('比较磁盘内容', () => void diff())
  action('复制全文', async () => {
    try {
      const raw = await invoke<string>('get_document_text', {tab: tab.id})
      if (!current()) return
      await navigator.clipboard.writeText(raw)
      detail.textContent = '已复制当前 Markdown 全文'
    } catch { detail.textContent = '复制失败，请另存为文件' }
  })
  action('另存为', () => { close(); if (current()) void doSaveAs(tab) })
  if (path && tab.dirty) action('保存', () => {
    close()
    if (current()) void doSave()
    else renderStats('文稿已变化，请重新确认')
  })
  const done = action('关闭', close)
  box.append(title, list, detail, actions)
  back.append(box)
  back.onclick = event => { if (event.target === back) close() }
  document.body.append(back)
  const dispose = openModal(box, close, done)
  if (compare) await diff()
}
