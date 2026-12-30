import type { Tab } from '../app/types'

/**
 * 一份短暂的只读结果。全选、退出全选、切分栏可能连续发生在同一修订上。
 * 只合并当前标签已保存版本的读取，避免并发解码；不作为编辑基线或保存依据。
 */
export class SourceRevision {
  private last?: { tab: Tab; revision: number; saved?: number; task: Promise<string> }
  private timer?: ReturnType<typeof setTimeout>
  // 切换时可能还有一份快照正在解码。队列只保留完成信号，不能把全文作为尾值传递。
  private pending?: Promise<void>

  clear() {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.last = undefined
  }

  read(tab: Tab, load: () => Promise<string>) {
    const previous = this.last
    const clean = !tab.dirty && !tab.saving && !tab.closing && !tab.restoredPending && !tab.unresolvedDraft
    if (clean && previous?.tab === tab && previous.revision === tab.rev && previous.saved === tab.savedAt)
      return previous.task
    this.clear()
    const task = this.pending ? this.pending.then(load) : load()
    const completion = task.then(() => {}, () => {})
    this.pending = completion
    void completion.then(() => {
      if (this.pending === completion) this.pending = undefined
    })
    if (!clean || tab.byteLen > 12 * 1024 * 1024) return task
    const record = { tab, revision: tab.rev, saved: tab.savedAt, task }
    this.last = record
    void task.then(() => {
      if (this.last !== record) return
      if (tab.dirty || tab.rev !== record.revision || tab.closing) return this.clear()
      this.timer = setTimeout(() => this.clear(), 1200)
    }, () => { if (this.last === record) this.clear() })
    return task
  }
}
