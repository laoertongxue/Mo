import type { SyncRootResult } from '../app/types'
import { openModal } from '../ui/modal'

/** 只展示后端计算的操作，确认令牌不从界面中的路径或数量重建。 */
export function reviewGroups(r: SyncRootResult) {
  const remote = '删除远端：'
  const local = '本地移入回收站：'
  const named = (prefix: string) =>
    r.pending_delete_names.filter(s => s.startsWith(prefix)).map(s => s.slice(prefix.length))
  const del = named(remote)
  const trash = named(local)
  const groups: [string, string[], boolean][] = [
    ['删除远端',del,true],
    ['本地移入回收站',trash,true],
    ['上传到远端',r.planned_upload_names,false],
    ['下载到本地',r.planned_download_names,false],
    ['保留冲突版本',r.planned_conflict_names,false],
    ['跳过',r.planned_skip_names,false],
    ['无法处理',r.errors,true],
  ]
  const complete = !!r.sync_target && del.length + trash.length === r.pending_deletes &&
    r.pending_deletes === r.pending_delete_names.length && r.planned_uploads === r.planned_upload_names.length &&
    r.planned_downloads === r.planned_download_names.length && r.planned_conflicts === r.planned_conflict_names.length
  return {groups:groups.filter(([,paths])=>paths.length), complete}
}

export function reviewSync(r: SyncRootResult, changed: boolean): Promise<boolean> {
  const preview = !!r.pending_plan
  const {groups,complete} = reviewGroups(r)
  const blocked = !complete || r.errors.length > 0
  const destructive = r.pending_deletes > 0
  const dialog = document.createElement('dialog')
  dialog.className = 'sync-review'
  dialog.setAttribute('aria-labelledby','sync-review-title')
  const title = document.createElement('h2')
  title.id = 'sync-review-title'
  title.textContent = !preview ? '同步结果' : changed ? '文件或目标已变化，请重新核对' : '确认文件夹同步'
  const path = document.createElement('p')
  path.className = 'sync-target'
  path.textContent = r.sync_target
  const description = document.createElement('p')
  description.textContent = !preview
    ? `上传 ${r.uploaded} · 下载 ${r.downloaded} · 删除远端 ${r.deleted_remote} · 本地回收 ${r.trashed_local} · 冲突 ${r.conflicts} · 跳过 ${r.skipped}`
    : blocked ? '清单不完整或存在错误，已暂停同步。请检查后重新扫描。'
    : '本次扫描未改动文件。确认后仅执行以下清单，内容或目标变化时需重新确认。'
  const list = document.createElement('section')
  list.className = 'sync-entries'
  const rows: [string,string[],boolean][] = preview ? groups : [
    ['需处理',r.errors,true],['冲突副本',r.conflict_paths,false],['已跳过',r.planned_skip_names,false]
  ]
  for(const [label,paths,caution] of rows) {
    if (!paths.length) continue
    const group = document.createElement('details')
    group.open = caution || paths.length < 8
    const summary = document.createElement('summary')
    summary.textContent = label + ' · ' + paths.length
    if (caution) summary.className='sync-danger'
    const entries=document.createElement('ol')
    for(const name of paths) {
      const li=document.createElement('li')
      li.textContent=name
      entries.append(li)
    }
    group.append(summary,entries)
    list.append(group)
  }
  if (preview && !rows.length) list.textContent='没有需要传输或删除的文件。'
  const footer = document.createElement('footer')
  const cancel=document.createElement('button')
  cancel.textContent=preview && !blocked ? '取消' : '关闭'
  footer.append(cancel)
  const submit=document.createElement('button')
  if(preview && !blocked) {
    submit.textContent=destructive ? `同步并处理 ${r.pending_deletes} 项删除` : '确认同步'
    submit.className=destructive?'sync-delete':'sync-apply'
    footer.append(submit)
  }
  dialog.append(title,path,description,list,footer)
  document.body.append(dialog)
  return new Promise(resolve=>{
    let settled=false
    function done(ok:boolean) {
      if(settled)return
      settled=true
      release()
      dialog.close()
      dialog.remove()
      resolve(ok)
    }
    dialog.showModal()
    const release=openModal(dialog,()=>done(false),cancel)
    cancel.onclick=()=>done(false)
    submit.onclick=()=>done(preview && !blocked)
    dialog.oncancel=e=>{e.preventDefault();done(false)}
    dialog.onkeydown=e=>e.stopPropagation()
  })
}
