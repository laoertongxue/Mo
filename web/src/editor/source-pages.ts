import { installLongScroll } from '../long-scroll.ts'
import { invoke } from './document-channel.ts'
import { diff, normalizeSource, normToRaw, rawToNorm } from '../proxy.ts'
import { SourceLines } from './source-window.ts'
import { editTail } from './session.ts'
import type { EditOut } from '../app/types'

type Direction = HTMLTextAreaElement['selectionDirection']
export type SourceRange = { start: number; end: number; direction: Direction }
export type SourcePage = {
  origin: number; first: number; total: number; extent: number; raw: string; version: number; crlf: boolean
}
type Binding = { tab: string; page: SourcePage; lines: SourceLines; invalid?: boolean; refresh?: boolean }
export type PageInput = {
  owner: Binding; start: number; end: number; text: string
  base: string; delta: {start: number; end: number; text: string}; across: boolean
}
type ChangeResult = { out: EditOut; version: number; total: number; extent: number }

const rowHeight = 22
const focus = (s: SourceRange) => s.direction === 'backward' ? s.start : s.end
export const point = (at: number): SourceRange => ({ start: at, end: at, direction: 'none' })

/** 控件使用页内 LF 坐标。命令、保存位置、跨页选区及 Rust 使用全局原文坐标。 */
export function localSelection(p: SourcePage, start: number, end: number, direction: Direction): SourceRange {
  return { start: p.origin + normToRaw(p.raw, start), end: p.origin + normToRaw(p.raw, end), direction }
}

export function projectSelection(p: SourcePage, sel: SourceRange) {
  const local = (x: number) => rawToNorm(p.raw, Math.max(0, Math.min(x - p.origin, p.raw.length)))
  return { start: local(sel.start), end: local(sel.end), direction: sel.direction,
    clipped: sel.start < p.origin || sel.end > p.origin + p.raw.length }
}

/** 在 input 同步阶段固定范围。IPC 回包期间的下一笔不能使用上一次的光标。 */
export function pageInput(owner: Binding, value: string, caret: number, selected?: SourceRange): PageInput | undefined {
  const p = owner.page
  const base = normalizeSource(p.raw)
  const insertEol = (s: string) => p.crlf ? s.replace(/\n/g, '\r\n') : s
  if (selected) {
    const local = projectSelection(p, selected)
    const suffix = base.length - local.end
    if (value.length < local.start + suffix || !value.startsWith(base.slice(0, local.start)) ||
        !value.endsWith(base.slice(local.end))) throw new Error('跨页输入与选区不一致')
    const inserted = value.slice(local.start, value.length - suffix)
    const text = insertEol(inserted)
    const prefixRaw = selected.start > p.origin + p.raw.length ? '' : p.raw.slice(0, normToRaw(p.raw, local.start))
    const suffixRaw = selected.end < p.origin ? '' : p.raw.slice(normToRaw(p.raw, local.end))
    p.origin = selected.start - prefixRaw.length
    p.raw = prefixRaw + text + suffixRaw
    p.extent += text.length - (selected.end - selected.start)
    owner.lines = new SourceLines(normalizeSource(p.raw))
    owner.refresh = true
    return { owner, start: selected.start, end: selected.end, text, base,
      delta: { start: local.start, end: local.end, text: inserted }, across: true }
  }
  const d = diff(base, value, caret)
  if (!d) return
  const start = normToRaw(p.raw, d.start), end = normToRaw(p.raw, d.end)
  const text = insertEol(d.text)
  const previous = owner.lines.starts.length
  p.raw = p.raw.slice(0, start) + text + p.raw.slice(end)
  p.extent += text.length - (end - start)
  owner.lines = new SourceLines(value)
  p.total += owner.lines.starts.length - previous
  return { owner, start: p.origin + start, end: p.origin + end, text, base, delta: d, across: false }
}

/** 仅缓存同一标签、修订和视口高度下的滚动片段。不能把可变的编辑页本身放入缓存。 */
export class ScrollPages {
  private recent = new Map<number, SourcePage>()
  private budget = 0
  private scope = ''

  clear() {
    this.recent.clear()
    this.budget = 0
    this.scope = ''
  }

  get(tab: string, version: number, rows: number, line: number) {
    if (this.scope !== JSON.stringify([tab, version, rows])) return
    const hit = this.recent.get(line)
    if (!hit) return
    this.recent.delete(line)
    this.recent.set(line, hit)
    return { ...hit }
  }

  remember(tab: string, page: SourcePage, rows: number, line: number) {
    const scope = JSON.stringify([tab, page.version, rows])
    if (scope !== this.scope) this.clear()
    this.scope = scope
    this.budget -= this.recent.get(line)?.raw.length ?? 0
    this.recent.delete(line)
    this.budget += page.raw.length
    this.recent.set(line, { ...page })
    while (this.budget > 128 * 1024 || this.recent.size > 12) {
      const oldest = this.recent.keys().next().value!
      this.budget -= this.recent.get(oldest)!.raw.length
      this.recent.delete(oldest)
    }
  }
}

export class SourcePages {
  private area: HTMLTextAreaElement
  private frame = document.createElement('div')
  private space = document.createElement('div')
  private readonly cache = new ScrollPages()
  private bound?: Binding
  private outside?: SourceRange
  private sequence = 0
  private composing = false
  private pointer = false
  private frameTask = 0
  private running: Promise<void> = Promise.resolve()
  private switching = false
  private syncBar?: () => void
  private installed = false
  private pending?: { request: number; row: number }

  get page() { return this.bound?.page }
  get tab() { return this.bound?.tab }
  get active() { return !!this.bound }
  get clipped() { return !!this.outside }
  get settled() { return this.running }

  constructor(area: HTMLTextAreaElement) {
    this.area = area
    this.frame.id = 'srcframe'
    this.space.setAttribute('aria-hidden', 'true')
    area.before(this.frame)
    this.frame.append(this.space, area)
    const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!
    const client = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!
    const host = () => this.active ? this.frame : area
    Object.defineProperties(area, {
      scrollTop: {
        get: () => scroll.get!.call(host()),
        set: (n: number) => { scroll.set!.call(host(), n); if (this.active) this.follow() },
      },
      scrollHeight: {get: () => height.get!.call(host())},
      clientHeight: {get: () => client.get!.call(host())},
    })
    const select = area.select.bind(area)
    area.select = () => {
      if (!this.page) return select()
      this.paintSelection({ start: 0, end: this.page.extent, direction: 'forward' })
    }
    this.frame.addEventListener('scroll', () => {
      if (!this.active) return
      this.scheduleFollow()
      area.dispatchEvent(new Event('scroll'))
    }, { passive:true })
    area.addEventListener('pointerdown', () => { this.outside = undefined; this.pointer = true; this.sequence++ })
    window.addEventListener('pointerup', () => { if (this.pointer) { this.pointer = false; this.follow() } })
    window.addEventListener('pointercancel', () => { this.pointer = false })
    area.addEventListener('compositionstart', () => { this.composing = true; this.sequence++ })
    area.addEventListener('compositionend', () => { this.composing = false })
    area.addEventListener('keydown', e => this.key(e))
    area.addEventListener('keyup', () => this.revealCaret())
    // 分栏及窗口尺寸变化后可能露出原页没有覆盖的部分。
    if (typeof ResizeObserver !== 'undefined')
      new ResizeObserver(() => this.scheduleFollow()).observe(this.frame)
    for (const action of ['copy','cut']) area.addEventListener(action, (e) => {
      if (!this.outside || this.composing || this.outside.start === this.outside.end) return
      e.preventDefault()
      area.dispatchEvent(new Event('mo-source-' + action))
    })
  }

  private scheduleFollow() {
    if (!this.active || this.frameTask) return
    this.frameTask = requestAnimationFrame(() => {
      this.frameTask = 0
      this.follow()
    })
  }

  selection(): SourceRange {
    const a = this.area
    if (this.outside) return {...this.outside}
    if (!this.page) throw new Error('源码窗口未就绪')
    return localSelection(this.page, a.selectionStart, a.selectionEnd, a.selectionDirection)
  }

  private paintSelection(sel: SourceRange) {
    const p = this.page!
    const view = projectSelection(p, sel)
    this.outside = view.clipped ? {...sel} : undefined
    if (this.area.selectionStart !== view.start || this.area.selectionEnd !== view.end ||
        (view.start !== view.end && this.area.selectionDirection !== view.direction))
      this.area.setSelectionRange(view.start, view.end, view.direction)
  }

  private layout() {
    const { page, lines } = this.bound!
    const pad = this.padding()
    const height = page.total * rowHeight + 'px'
    const rangeChanged = this.space.style.height !== height
    if (rangeChanged) this.space.style.height = height
    this.area.style.top = (page.first * rowHeight + pad) + 'px'
    this.area.style.height = (lines.starts.length * rowHeight) + 'px'
    if (rangeChanged) this.syncBar?.()
  }

  close() {
    this.sequence++
    if (this.frameTask) cancelAnimationFrame(this.frameTask)
    this.frameTask = 0
    this.pending = undefined
    this.outside = undefined
    this.cache.clear()
    this.bound = undefined
    this.pointer = this.composing = false
    this.switching = false
    this.frame.removeAttribute('data-window')
    this.area.style.removeProperty('height')
    this.area.style.removeProperty('top')
    this.space.style.removeProperty('height')
    this.area.dispatchEvent(new Event('mo-source-reset'))
    this.area.value = ''
  }

  /** 初次打开、跳转和命令回读。函数可能在编辑队列内执行，不能等自身完成。 */
  show(tab: string, selection: SourceRange, reveal = true, row?: number) {
    const request = ++this.sequence
    this.cache.clear()
    this.running = this.load(request, tab, selection, reveal, row)
    return this.running
  }

  private async load(request: number, tab: string, sel: SourceRange, reveal: boolean, line?: number) {
    const rows = Math.max(24, Math.ceil((this.frame.clientHeight || window.innerHeight) / rowHeight))
    const hit = line !== undefined && this.tab === tab && this.page
      ? this.cache.get(tab, this.page.version, rows, line) : undefined
    const page = hit ?? await invoke<SourcePage>('source_page', {
      tab, rows, line, at: line === undefined ? focus(sel) : undefined,
    })
    if (request !== this.sequence || this.composing) return
    if (!hit && line !== undefined) this.cache.remember(tab, page, rows, line)
    // app/dom 在启动时早于平台标记。等首次读页成功后再装配，并且只安装一次。
    if (!this.installed) {
      this.syncBar = installLongScroll(this.frame, this.space)
      this.installed = true
    }
    const norm = normalizeSource(page.raw)
    const left = this.area.scrollLeft
    this.bound = {tab, page, lines:new SourceLines(norm)}
    this.pending = undefined
    this.frame.dataset.window = '1'
    this.area.dispatchEvent(new Event('mo-source-reset'))
    if (this.area.value !== norm) this.area.value = norm
    this.layout()
    this.area.scrollLeft = left
    const clip = (at:number) => Math.max(0, Math.min(at, page.extent))
    this.paintSelection({ start:clip(sel.start), end:clip(sel.end), direction:sel.direction })
    if (reveal) this.revealCaret(true)
  }

  private revealCaret(center=false) {
    if (!this.bound || this.composing) return
    const { page, lines } = this.bound
    const at = focus(this.selection())
    if (at < page.origin || at > page.origin + page.raw.length) return
    const row = page.first + lines.line(rawToNorm(page.raw, at-page.origin))
    const y = row * rowHeight + this.padding()
    const top = this.frame.scrollTop, h = this.frame.clientHeight
    if (center || y < top || y + rowHeight > top + h) this.frame.scrollTop = Math.max(0, y - h * .36)
    this.follow()
  }

  private follow() {
    if (!this.bound || this.composing || this.pointer || this.switching || !this.frame.clientHeight) return
    const { page, lines, tab } = this.bound
    const row = Math.min(page.total-1, this.topRow())
    const bottom = row + Math.ceil(this.frame.clientHeight/rowHeight)
    const end = page.first + lines.starts.length
    if ((row >= page.first + 4 || page.first === 0) && (bottom <= end - 4 || end >= page.total)) {
      if (this.pending?.request === this.sequence) this.sequence++
      return
    }
    // scrollTop 赋值会同步处理一次，随后还有同一位置的原生 scroll 事件。
    if (this.pending?.request === this.sequence && this.pending.row === row) return
    const request = ++this.sequence
    this.pending = {request, row}
    const sel = this.selection()
    this.running = (async () => {
      await editTail.get(tab)
      if (request !== this.sequence || this.composing || this.tab !== tab) return
      await this.load(request, tab, sel, false, row)
    })().catch(e => { if (request === this.sequence) this.failure(e) }).finally(() => {
      if (this.pending?.request === request) this.pending = undefined
    })
  }

  async select(start: number, end = start, direction: Direction = 'forward', reveal = true) {
    const sel = {start,end,direction}
    if (!this.bound) return
    const {page,tab} = this.bound
    const at = focus(sel)
    if (at < page.origin || at > page.origin+page.raw.length) {
      const request = ++this.sequence
      await editTail.get(tab)
      if (request === this.sequence && tab === this.tab) return this.show(tab,sel,reveal)
      return
    }
    this.sequence++
    this.paintSelection(sel)
    if (reveal) this.revealCaret(true)
  }

  private key(e: KeyboardEvent) {
    if (!this.page || this.composing || e.isComposing) return
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      if (e.key.toLowerCase()==='a') { e.preventDefault(); this.area.select(); return }
      if (['ArrowUp','Home','End','ArrowDown'].includes(e.key)) {
        e.preventDefault()
        const top=e.key==='ArrowUp'||e.key==='Home', r=this.selection()
        const anchor=r.direction==='backward'?r.end:r.start
        const dest=top?0:this.page.extent
        void this.select(e.shiftKey?Math.min(anchor,dest):dest,e.shiftKey?Math.max(anchor,dest):dest,top?'backward':'forward')
        return
      }
    }
    if (this.outside && !e.shiftKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault()
      void this.select(['ArrowLeft','ArrowUp'].includes(e.key)?this.outside.start:this.outside.end)
    }
  }

  capture(value: string, caret: number) {
    const owner = this.bound!
    this.sequence++
    const result = pageInput(owner, value, caret, this.outside)
    if (result) {
      this.cache.clear()
      if (result.across && normalizeSource(owner.page.raw) !== value) {
        this.area.value = normalizeSource(owner.page.raw)
        this.paintSelection(point(result.start + result.text.length))
      }
      this.outside = undefined
      this.layout()
    }
    return result
  }

  /** 分栏右侧确认了一笔修改。区间完全在窗口内可以直接更新，跨边界则回读新窗口。 */
  async reflect(start: number, end: number, text: string, out: EditOut) {
    if (!this.bound) return
    this.cache.clear()
    const { page, tab } = this.bound
    const sel = this.selection()
    const map = (at: number) => at < start ? at : at >= end ? at + out.u16_delta : start + text.length
    const next = { start: map(sel.start), end: map(sel.end), direction: sel.direction }
    const stop = page.origin + page.raw.length
    if (text.length - (end - start) !== out.u16_delta || end < page.origin ||
        (start < page.origin && end >= page.origin) || (start <= stop && end > stop) ||
        (out.source_lines !== page.total && start <= stop)) {
      await this.show(tab, next, false, this.topRow())
      return
    }
    this.sequence++
    page.extent += out.u16_delta
    page.version = out.source_version
    page.total = out.source_lines
    if (start <= stop) {
      page.raw = page.raw.slice(0, start-page.origin) + text + page.raw.slice(end-page.origin)
      const value = normalizeSource(page.raw)
      this.bound.lines = new SourceLines(value)
      this.area.value = value
    }
    this.layout()
    this.paintSelection(next)
  }

  private padding() {
    return parseFloat(getComputedStyle(this.frame).getPropertyValue('--source-inset')) || 0
  }

  private topRow() {
    const pad = this.padding()
    return Math.max(0, Math.floor((this.frame.scrollTop-pad)/rowHeight))
  }

  async commit(input: PageInput, merge: boolean, mergeSeed: boolean) {
    const {owner,start,end,text} = input
    if (owner.invalid) throw new Error('原有片段已失效')
    const result = await invoke<ChangeResult>('source_edit', {
      tab:owner.tab, change:{version:owner.page.version,start,end,text,merge,mergeSeed},
    })
    owner.page.version = result.version
    return result
  }

  finish(input: PageInput, result: ChangeResult) {
    if (this.bound !== input.owner) return
    const page = input.owner.page
    if (input.owner.refresh || page.raw.length > 98304) {
      const request = this.sequence
      const sel = this.selection()
      this.switching = true
      const tab = input.owner.tab
      this.running = Promise.resolve(editTail.get(tab)).then(async () => {
        if (this.bound === input.owner && this.sequence === request && !this.composing)
          await this.show(tab,sel)
      }).catch(e => this.failure(e)).finally(() => { if (this.tab === tab) this.switching=false })
    } else if (!this.composing && this.area.value === normalizeSource(page.raw)) {
      page.total = result.total
      this.layout()
      this.revealCaret()
    }
  }

  failure(e: unknown) {
    this.area.dispatchEvent(new CustomEvent('mo-source-error',{detail:String(e)}))
  }

  async read(start: number, end: number) {
    const owner = this.bound!
    await editTail.get(owner.tab)
    if (owner !== this.bound || owner.invalid) throw new Error('选区已变化')
    const version = owner.page.version
    const chunks:string[] = []
    while (start < end) {
      const next = Math.min(end, start+98304)
      const text = await invoke<string>('source_slice',{tab:owner.tab,version,start,end:next})
      if (!text || this.bound !== owner || owner.page.version !== version) throw new Error('选区已变化')
      chunks.push(text)
      start += text.length
    }
    return chunks.join('')
  }
}
