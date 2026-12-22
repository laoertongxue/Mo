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
  private hasMarkedUpdate = false
  private beforeComposition = ''

  private showPreedit(text: string) {
    if (text === this.preedit) return
    this.preedit = text
    this.opt.onPreedit?.(text, this.composeAt)
  }
  /** 组字起点（compositionstart 时的 selectionStart）。 */
  private composeAt = 0
  /** 同一轮 compositionend 后浏览器常再冒泡 input，避免重复提交。 */
  private confirmedValue: string | null = null

  constructor(
    private ta: HTMLTextAreaElement,
    private opt: ImeOptions,
  ) {
    ta.addEventListener('compositionstart', (e) => {
      if (this.composing) return
      this.beforeComposition = ta.value
      this.composing = true
      this.preedit = ''
      this.hasMarkedUpdate = false
      this.confirmedValue = null
      this.composeAt = this.ta.selectionStart ?? 0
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

    ta.addEventListener('compositionend', () => {
      if (!this.composing) return
      this.composing = false
      // 先提交：上层把确认字画成 pending，再关组字态——中间不闪空。
      this.confirmedValue = this.ta.value
      // Esc 取消和延迟上屏的空确认不应启动编辑、清空选区或截断重做历史。
      const changed = this.confirmedValue !== this.beforeComposition
      this.beforeComposition = ''
      if (changed) this.opt.onCommit(this.ta.value, this.ta.selectionStart ?? 0, 'ime-confirm')
      this.opt.onComposing?.(false)
      queueMicrotask(() => {
        this.confirmedValue = null
      })
    })

    ta.addEventListener('input', (event) => {
      if (this.composing) {
        // 部分输入法先给 insertCompositionText，或省略 compositionupdate。
        // 仅用作显示预编辑串；实际提交仍以 compositionend 的 textarea 为准。
        const e = event as InputEvent
        // 有些输入法只把增量字符放入 input.data，完整组字串优先取 compositionupdate。
        if (!this.hasMarkedUpdate && e.inputType === 'insertCompositionText' && e.data != null) this.showPreedit(e.data)
        return
      }
      // 同一轮 input 可能已经包含确认之后的下一键，只忽略内容相同的回声。
      const duplicate = this.confirmedValue === this.ta.value
      this.confirmedValue = null
      if (duplicate) return
      // 部分 WebView 在 compositionend 之后才写入选词。单字确认仍须独立撤销。
      const committed = (event as InputEvent).inputType === 'insertFromComposition'
      this.opt.onCommit(this.ta.value, this.ta.selectionStart ?? 0, committed ? 'ime-confirm' : 'input')
    })

    // 回车先交给系统 IME 选词，只拦截其派生的文本换行。
    ta.addEventListener('beforeinput', e => {
      if (this.composing && (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph')) {
        e.preventDefault()
      }
    })
  }

  get isComposing(): boolean {
    return this.composing
  }

  get composeStart(): number {
    return this.composeAt
  }

  /**
   * 把外部算出来的值写回 textarea。
   *
   * 组字期一律拒绝——这是打断输入机的头号原因（T1 的判据）。
   * 返回 false 表示"没写进去"。
   */
  writeBack(value: string): boolean {
    if (this.composing) return false
    if (this.ta.value !== value) this.ta.value = value
    return true
  }
}
