/**
 * IME 守卫：组字期**绝不**回写 textarea.value。
 *
 * 三条硬规则（来自既有 IME 测试的 T1–T4，三平台通用）：
 * 1. `compositionstart` → 组字中；`compositionend` → 结束。
 * 2. 组字期的 `input` 事件只更新预编辑文本，**不**把渲染结果写回 value。
 *    外部回写会打断输入法，候选窗直接消失（Windows WebView2 最常见的坑）。
 * 3. `keydown` 只用 `compositionstart/end` 跟踪的 `this.composing` 判断选词：
 *    组字期的 Enter 是"选词"，不是"换行"。不要用裸 `keyCode === 229`，
 *    也不要单独信 `e.isComposing`——macOS 中文 IME 未组字时二者都可能误报，
 *    会把正常换行一并打死。
 *
 * 预编辑：代理 textarea 透明看不见字，必须把 composition 串抛给渲染层画幽灵文本。
 * compositionend 先 onCommit（由上层画 pending），再通知组字结束——避免确认瞬间闪空。
 */

export type ImeCommitReason = 'input' | 'ime-confirm'
/** 上层再区分粘贴来源：单字粘贴也不并入键入 burst。 */
export type ProxyInputReason = ImeCommitReason | 'paste'

export type ImeOptions = {
  /** 组字结束（或非组字的 input）→ 把当前 value 提交出去。 */
  onCommit: (value: string, selectionStart: number, reason: ImeCommitReason) => void
  /** 组字状态变化（UI 提示用）。 */
  onComposing?: (composing: boolean) => void
  /**
   * 预编辑更新。`text` 为空表示清空幽灵。
   * `at` 是组字起点在 textarea.value 里的偏移（组字开始时记下，期间不变）。
   */
  onPreedit?: (text: string, at: number) => void
}

/** macOS WebKit + IME 下 Enter 的 e.key 经常是 Unidentified/Process，必须看 code。 */
export function isEnterKey(e: KeyboardEvent): boolean {
  if (e.key === 'Enter') return true
  if (e.code === 'Enter' || e.code === 'NumpadEnter') return true
  // 老路径：少数环境只给 keyCode 13（不要用 229——那是 IME 占位）。
  return e.keyCode === 13
}

export class ImeGuard {
  private composing = false
  private preedit = ''
  // 某些输入法在 Esc 取消前会先发空 compositionupdate，代理内仍保留上一串拼音。
  private lastMarked = ''
  private hasMarkedUpdate = false
  private beforeComposition = ''

  private showPreedit(text: string) {
    if (text === this.preedit) return
    this.preedit = text
    if (text) this.lastMarked = text
    this.opt.onPreedit?.(text, this.composeAt)
  }
  /** 组字起点（compositionstart 时的 selectionStart）。 */
  private composeAt = 0
  private selectionEnd = 0
  private direction: HTMLTextAreaElement['selectionDirection'] = 'none'
  private delayedText = ''
  private deferredCaret?: { value: string; at: number }
  /** 同一轮 compositionend 后浏览器常再冒泡 input，避免重复提交。 */
  private confirmedValue: string | null = null

  private confirm() {
    this.opt.onCommit(this.ta.value, this.ta.selectionStart ?? 0, 'ime-confirm')
    // 同段选区替换会在回调里同步重写代理框，回声读取的是回写后的值。
    this.confirmedValue = this.ta.value
  }

  private readonly ta: HTMLTextAreaElement
  private readonly opt: ImeOptions

  constructor(
    ta: HTMLTextAreaElement,
    opt: ImeOptions,
  ) {
    this.ta = ta
    this.opt = opt
    ta.addEventListener('compositionstart', (e) => {
      if (this.composing) return
      this.beforeComposition = ta.value
      this.composing = true
      this.preedit = ''
      this.lastMarked = ''
      this.hasMarkedUpdate = false
      this.confirmedValue = null
      this.delayedText = ''
      this.composeAt = this.ta.selectionStart ?? 0
      this.selectionEnd = ta.selectionEnd ?? this.composeAt
      this.direction = ta.selectionDirection
      this.opt.onComposing?.(true)
      // 部分输入法首键不发 compositionupdate，立刻补一帧。
      const text = (e as CompositionEvent).data ?? ''
      if (text) this.showPreedit(text)
    })

    ta.addEventListener('compositionupdate', (e) => {
      if (!this.composing) return
      this.hasMarkedUpdate = true
      const text = e.data ?? ''
      this.showPreedit(text)
    })

    ta.addEventListener('compositionend', (e) => {
      if (!this.composing) return
      this.composing = false
      let base = this.beforeComposition
      // 取消时部分输入机会先删掉选区或留下拼音。只回滚原选区内的临时改动。
      if (e.data === '') {
        const text = this.replacementText(base, ta.value)
        if (ta.value === base || text === '' || text === this.lastMarked) {
          if (ta.value !== base) ta.value = base
          if (ta.selectionStart !== this.composeAt || ta.selectionEnd !== this.selectionEnd ||
              ta.selectionDirection !== this.direction) {
            ta.setSelectionRange(this.composeAt, this.selectionEnd, this.direction)
          }
        }
      }
      this.beforeComposition = ''
      this.lastMarked = ''
      // 组字中途合段或撤销已经落地。旧代理框只提供本次上屏串，不能覆盖新段的其余部分。
      const target = this.deferredCaret
      if (target) {
        this.deferredCaret = undefined
        const text = ta.value === base ? '' : this.replacementText(base, ta.value) ?? e.data ?? ''
        base = target.value
        this.composeAt = this.selectionEnd = target.at
        ta.value = base.slice(0, target.at) + text + base.slice(target.at)
        const caret = target.at + text.length
        ta.setSelectionRange(caret, caret)
      }
      // 先提交再关组字态。取消和延迟上屏的空确认不能清空选区或截断重做历史。
      if (ta.value !== base) this.confirm()
      else {
        this.confirmedValue = base
        this.delayedText = e.data ?? ''
      }
      this.opt.onComposing?.(false)
    })

    ta.addEventListener('input', (event) => {
      if (this.composing) {
        // 部分输入法先给 insertCompositionText，或省略 compositionupdate。
        // 仅用作显示预编辑串；实际提交仍以 compositionend 的 textarea 为准。
        const e = event as InputEvent
        // 有些输入法只把增量字符放入 input.data，完整组字串优先取 compositionupdate。
        if (!this.hasMarkedUpdate && e.inputType === 'insertCompositionText' && e.data != null) {
          const marked = this.replacementText(this.beforeComposition, ta.value)
          this.showPreedit(marked || e.data)
        }
        return
      }
      // 回声可能跨微任务甚至连续到达。值一变立即放行，避免吞掉下一键。
      if (this.confirmedValue === ta.value) return
      // 部分 WebView 在 compositionend 之后才写入选词。单字确认仍须独立撤销。
      const committed = event.inputType === 'insertFromComposition' ||
        ((event.inputType === 'insertText' || event.inputType === 'insertCompositionText') &&
          this.delayedText !== '' && this.confirmedValue !== null &&
          this.replacementText(this.confirmedValue, ta.value) === this.delayedText)
      if (event.isComposing && !committed) return
      this.delayedText = ''
      this.confirmedValue = null
      if (committed) this.confirm()
      else this.opt.onCommit(ta.value, ta.selectionStart ?? 0, 'input')
    })

    // 回车先交给系统 IME 选词，只拦截其派生的文本换行。
    ta.addEventListener('beforeinput', e => {
      if (!this.composing && this.confirmedValue !== null && this.confirmedValue !== ta.value) {
        this.confirmedValue = null
        this.delayedText = ''
      }
      if (this.composing && (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph')) {
        e.preventDefault()
      }
    })
  }

  /** 离开源码时解绑输入法回声，避免最后一次选词仍持有全文。 */
  releaseCommittedText() {
    if (this.composing) return
    this.beforeComposition = ''
    this.confirmedValue = null
    this.deferredCaret = undefined
    this.delayedText = ''
  }

  get isComposing(): boolean {
    return this.composing
  }

  get composeStart(): number {
    return this.composeAt
  }

  /** 仅记录新落点，系统持有预编辑文本时不写 value 或选区。 */
  deferCaret(value: string, at: number) {
    if (this.composing) this.deferredCaret = { value, at }
  }

  /** 按组字前选区取完整替换串，保留与原文相同的首尾。 */
  replacementText(base: string, value: string): string | null {
    const suffix = base.slice(this.selectionEnd)
    if (value.length < this.composeAt + suffix.length ||
        !value.startsWith(base.slice(0, this.composeAt)) || !value.endsWith(suffix)) return null
    return value.slice(this.composeAt, value.length - suffix.length)
  }

  /**
   * 把外部算出来的值写回 textarea。
   *
   * 组字期一律拒绝——这是打断输入机的头号原因（T1 的判据）。
   * 返回 false 表示"没写进去"。
   */
  writeBack(value: string): boolean {
    if (this.composing) return false
    if (this.ta.value !== value) {
      this.confirmedValue = null
      this.delayedText = ''
      this.ta.value = value
    }
    return true
  }
}
