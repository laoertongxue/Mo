/**
 * M4.1：数学公式渲染（KaTeX）。
 *
 * comrak 只负责**识别**公式，**排版由 KaTeX 做**。实测（comrak 1.1.0，
 * 在 src-tauri 里加临时测试打印出来的原始 HTML）：
 *
 *   行内 `$a+b$`   → <span data-math-style="inline">a+b</span>
 *   行内 `$$x^2$$` → <span data-math-style="display">x^2</span>
 *   行间 `$$…$$`   → <div data-math-style="display">\nx^2\n</div>
 *   围栏 ```math   → <pre><code class="language-math" data-math-style="display">x^2\n</code></pre>
 *   围栏 ```katex  → <pre><code class="language-katex">x^2\n</code></pre>
 *
 * 定界符 `$` / `$$` 已经被 comrak 剥掉了；下面仍做一次防御性剥离
 * （raw HTML 里的 `$…$` 是带着定界符进来的）。
 */
// 保留导出需要的样式，仅在有数学内容时加载排版引擎。
let katex: typeof import('katex').default
import 'katex/dist/katex.min.css'

/** 已增强过的节点（幂等靠它，避免重复套娃）。 */
// 只缓存公式排版，与每个挂载点自己的 data-src 和选区隔离。
const formulaHtml = new Map<string, string>()
const DONE = 'data-md-enhanced'

/** 围栏代码块形式的数学（comrak 的 ```math；用户也可能写 ```katex）。 */
const FENCED = 'code.language-math, code.math, code.language-katex'

/**
 * 文本里的行内公式：用 Pandoc 的启发式（定界符后不能是空白，收尾定界符前也不能是空白），
 * 这样 `$100 和 $200` 这种金额不会被当成公式。负向后查防 `\$` 转义。
 */
const DOLLARS = /(?<!\\)\$\$([^\s$][^$\n]*?)(?<=\S)\$\$|(?<!\\)\$([^\s$][^$\n]*?)(?<=\S)\$/g

/** 剥掉公式外面的 `$` / `$$` 定界符。 */
function stripDelimiters(s: string): string {
  const t = s.trim()
  if (t.length > 4 && t.startsWith('$$') && t.endsWith('$$')) return t.slice(2, -2).trim()
  if (t.length > 2 && t.startsWith('$') && t.endsWith('$')) return t.slice(1, -1).trim()
  return t
}

/**
 * 渲染成 KaTeX HTML 并包进容器。
 *
 * - `throwOnError: false` → 公式写错时 KaTeX 自己画红色错误文本（`.katex-error`），不抛异常。
 * - `old` 是被替换掉的原节点：用来定标签（段落里的 `$$x$$` 是 `<span>`，
 *   换 `<div>` 会变成 `<p>` 里塞 `<div>` 的非法嵌套）和搬 `data-src`（光标映射靠它）。
 */
function build(tex: string, display: boolean, old: Element | null): HTMLElement {
  const tag = display && old !== null && old.tagName !== 'SPAN' ? 'div' : 'span'
  const el = document.createElement(tag)
  el.className = display ? 'md-math-display' : 'md-math'
  el.setAttribute(DONE, '1')
  const src = old?.getAttribute('data-src')
  if (src) el.setAttribute('data-src', src)
  try {
    const key = (display ? 'D' : 'I') + tex
    let html = formulaHtml.get(key)
    if (html === undefined) {
      html = katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        output: 'html',
      })
      if (tex.length < 2048 && html.length < 16384) {
        if (formulaHtml.size >= 48) formulaHtml.delete(formulaHtml.keys().next().value!)
        formulaHtml.set(key, html)
      }
    }
    el.innerHTML = html
    if (html.includes('class="katex-error"')) {
      el.title = '公式语法有误，请检查括号和命令'
      const error = el.querySelector<HTMLElement>('.katex-error')
      if (error) error.title = el.title + '\n' + error.title
    }
  } catch {
    // 理论上 throwOnError:false 不会抛；真抛了就退回原始文本，绝不把异常抛给调用方
    el.title = '公式排版失败，已保留源码'
    el.textContent = tex
  }
  return el
}

/** 把 root 里的数学公式渲染成 KaTeX。幂等：重复调用不会重复渲染。 */
export async function renderMath(root: HTMLElement): Promise<void> {
  if (!root.querySelector(FENCED + ', [data-math-style]') && !root.textContent?.includes('$')) return
  if (!katex) katex = (await import('katex')).default
  // 1) 围栏代码块（```math / ```katex）：连 `<pre>` 一起换掉
  for (const code of root.querySelectorAll<HTMLElement>(FENCED)) {
    if (code.hasAttribute(DONE)) continue
    const tex = stripDelimiters(code.textContent ?? '')
    if (!tex) continue
    const old = code.parentElement?.tagName === 'PRE' ? code.parentElement : code
    old.replaceWith(build(tex, true, old))
  }

  // 2) comrak 标记的元素（`[data-math-style]`）
  for (const old of root.querySelectorAll<HTMLElement>('[data-math-style]')) {
    if (old.hasAttribute(DONE)) continue
    const tex = stripDelimiters(old.textContent ?? '')
    if (!tex) continue
    const display = old.getAttribute('data-math-style') === 'display'
    old.replaceWith(build(tex, display, old))
  }

  // 3) 文本里的 `$…$`（raw HTML 里的行内公式 comrak 认不出来）
  renderDollars(root)
}

/** 文本里的 `$…$` / `$$…$$`（raw HTML 里的行内公式）。 */
function renderDollars(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)

  for (const node of nodes) {
    const text = node.data
    if (!text.includes('$')) continue
    const parent = node.parentElement
    // 代码 / 脚本里的 `$` 是字面量；已经渲染好的公式里面也不再扫
    if (!parent || parent.closest('code, pre, script, style, [data-md-enhanced]')) continue

    const parts: (string | HTMLElement)[] = []
    let last = 0
    DOLLARS.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = DOLLARS.exec(text)) !== null) {
      const tex = (m[1] ?? m[2]).trim()
      if (!tex) continue
      parts.push(text.slice(last, m.index))
      parts.push(build(tex, m[1] !== undefined, null))
      last = m.index + m[0].length
    }
    if (!parts.length) continue
    parts.push(text.slice(last))

    const frag = document.createDocumentFragment()
    for (const p of parts) {
      frag.appendChild(typeof p === 'string' ? document.createTextNode(p) : p)
    }
    node.replaceWith(frag)
  }
}

/**
 * 自检：在浏览器里跑真实断言，返回可读结果（多行，`\n` 分隔）。
 * 用来在没有人工点检的情况下确认 KaTeX 渲染链路是通的。
 */
export async function runMathSelfTest(): Promise<string> {
  const lines: string[] = []
  let pass = 0
  let total = 0
  const check = (name: string, expected: string, actual: string, ok: boolean) => {
    total += 1
    if (ok) pass += 1
    lines.push(`${ok ? '通过' : '失败'}｜${name}`)
    lines.push(`  预期：${expected}`)
    lines.push(`  实际：${actual}`)
  }

  // 1. 行内公式（comrak 的 data-math-style 标记）
  {
    const root = document.createElement('div')
    root.innerHTML = '<p>行内 <span data-math-style="inline">a+b</span> 文字</p>'
    await renderMath(root)
    const box = root.querySelector('.md-math')
    const hasKatex = !!box?.querySelector('.katex')
    const left = root.querySelector('[data-math-style]')
    check(
      '行内公式（data-math-style=inline）',
      '容器 .md-math + 内含 .katex + 原标记被替换掉',
      `容器=${box?.className ?? '无'}｜.katex=${hasKatex}｜残留标记=${left !== null}`,
      !!box && hasKatex && !left,
    )
  }

  // 2. 行内公式（纯文本 `$a+b$`）
  {
    const root = document.createElement('div')
    root.innerHTML = '<p>行内 $a+b$ 文字</p>'
    await renderMath(root)
    const ok = root.querySelector('.md-math .katex') !== null
    check(
      '行内公式（纯文本 $a+b$）',
      '含 .md-math 里的 .katex',
      `html=${root.innerHTML}`,
      ok,
    )
  }

  // 3. 行间公式
  {
    const root = document.createElement('div')
    root.innerHTML = '<div data-math-style="display">x^2</div>'
    await renderMath(root)
    const ok = root.querySelector('.md-math-display .katex-display') !== null
    check(
      '行间公式（data-math-style=display）',
      '含 .md-math-display 里的 .katex-display',
      `html=${root.innerHTML.slice(0, 120)}`,
      ok,
    )
  }

  // 4. 围栏代码块形式的公式
  {
    const root = document.createElement('div')
    root.innerHTML =
      '<pre><code class="language-math" data-math-style="display">x^2\n</code></pre>'
    await renderMath(root)
    const ok =
      root.querySelector('.md-math-display .katex-display') !== null &&
      root.querySelector('pre') === null
    check(
      '围栏代码块公式（```math）',
      '含 .katex-display，且原来的 <pre> 已被换掉',
      `html=${root.innerHTML.slice(0, 120)}`,
      ok,
    )
  }

  // 5. 未知命令：不抛异常，KaTeX 自己把它标成红色错误文本
  //    （实测 KaTeX 0.19：未知命令走 `color:#cc0000`，不是 `.katex-error`）
  {
    const root = document.createElement('div')
    root.innerHTML = '<p><span data-math-style="inline">\\badcmd</span></p>'
    let threw = ''
    try {
      await renderMath(root)
    } catch (e) {
      threw = String(e)
    }
    const red = root.innerHTML.includes('color:#cc0000')
    check(
      '非法公式 \\badcmd（未知命令）',
      '不抛异常，且渲染出红色错误文本',
      `异常=${threw || '无'}｜红色=${red}`,
      threw === '' && red,
    )
  }

  // 6. 真·语法错误：不抛异常，出 `.katex-error` 标记
  {
    const root = document.createElement('div')
    root.innerHTML = '<p><span data-math-style="inline">\\frac{1</span></p>'
    let threw = ''
    try {
      await renderMath(root)
    } catch (e) {
      threw = String(e)
    }
    const err = root.querySelector('.katex-error')
    check(
      '语法错误 \\frac{1',
      '不抛异常，且渲染出 .katex-error',
      `异常=${threw || '无'}｜.katex-error=${err !== null}`,
      threw === '' && !!err,
    )
  }

  // 7. 没有数学的普通文本：原样不动
  {
    const root = document.createElement('div')
    root.innerHTML = '<p>普通段落 <strong>粗体</strong> 100 元</p>'
    const before = root.innerHTML
    await renderMath(root)
    check(
      '无数学的普通文本',
      '渲染前后 HTML 一字不差',
      `前=${before}｜后=${root.innerHTML}`,
      before === root.innerHTML,
    )
  }

  // 8. 幂等：重复调用不套娃
  {
    const root = document.createElement('div')
    root.innerHTML = '<p><span data-math-style="inline">a+b</span></p>'
    await renderMath(root)
    const n1 = root.querySelectorAll('.katex').length
    await renderMath(root)
    const n2 = root.querySelectorAll('.katex').length
    check(
      '重复调用不套娃',
      '两次渲染后 .katex 都只有 1 个',
      `${n1} → ${n2}`,
      n1 === 1 && n2 === 1,
    )
  }

  lines.push('')
  lines.push(
    pass === total ? `数学自检 ${pass}/${total} 通过` : `数学自检 ${pass}/${total} 未全部通过`,
  )
  return lines.join('\n')
}
