/**
 * M4.2：mermaid 图表渲染。
 *
 * Rust 侧只输出带 `language-mermaid` 的代码块，**图表由前端渲染**。
 * mermaid 有好几 MB → **动态 import 懒加载**：文档里没有图表时首屏根本不下载它
 * （项目核心诉求是「大文件不卡」）。
 */
import type { Mermaid } from 'mermaid'

/** 已增强过的节点（幂等靠它，避免重复渲染）。 */
const DONE = 'data-md-enhanced'

/** 图表序号：mermaid 的 id 必须唯一且合法（只允许字母数字和短横）。 */
let seq = 0

/** 懒加载 + 初始化（整个进程只做一次）。 */
let mermaidPromise: Promise<Mermaid> | null = null
function loadMermaid(): Promise<Mermaid> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((m) => {
      m.default.initialize({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'strict',
        // WebKit 把 foreignObject 量成 1200×1200（无视 width/height 属性），mermaid 拿它当节点尺寸排版，整张图被撑爆
        htmlLabels: false,
      })
      return m.default
    }).catch(error => {
      mermaidPromise = null
      throw error
    })
  }
  return mermaidPromise
}

/**
 * 渲染失败时的降级：**保留原始代码文本** + 加一个错误提示。
 * 绝不抛给调用方（一个坏图表不能让整篇文档白屏）。
 */
function degrade(old: Element, src: string, err: unknown): void {
  const box = document.createElement('div')
  box.className = 'md-mermaid-error'
  box.setAttribute(DONE, '1')
  const src0 = old.getAttribute('data-src')
  if (src0) box.setAttribute('data-src', src0)

  const msg = document.createElement('div')
  msg.className = 'md-mermaid-error-msg'
  const detail = typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
    ? err.message
    : typeof err === 'string' ? err : '请检查 Mermaid 源码'
  const match = /\bline\s+(\d+)/i.exec(detail)
  const leading = src.slice(0, src.length - src.trimStart().length).split('\n').length - 1
  const line = match ? Number(match[1]) + leading : 0
  const valid = line > 0 && line <= src.trimEnd().split('\n').length
  if (valid) box.dataset.errorLine = String(line)
  msg.textContent = !src.trim() ? '图表为空，请输入 Mermaid 源码'
    : valid ? `图表渲染失败 · 请检查第 ${line} 行附近的语法`
    : /No diagram type/i.test(detail) ? '未识别图表类型，请检查首行（如 flowchart TD）'
    : '图表渲染失败 · ' + detail.split('\n')[0].slice(0, 120)
  msg.title = detail
  box.appendChild(msg)

  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = 'language-mermaid'
  code.setAttribute(DONE, '1')
  code.textContent = src
  pre.appendChild(code)
  box.appendChild(pre)

  old.replaceWith(box)
}

/** 把 root 里的 mermaid 代码块渲染成 SVG。失败降级成带错误提示的原始文本。 */
export async function renderDiagrams(root: HTMLElement, current: () => boolean = () => true): Promise<void> {
  for (const code of root.querySelectorAll<HTMLElement>('code.language-mermaid')) {
    if (!current()) return
    await renderDiagram(code, () => current() && root.contains(code))
  }
}

/** 编辑区只增强进入预热区的那一张图。导出仍通过 renderDiagrams 处理整个离屏文档。 */
export async function renderDiagram(
  code: HTMLElement,
  current: () => boolean,
  onPreview?: (box: HTMLElement) => void,
  waitForIdle?: (current: () => boolean) => Promise<void>,
): Promise<void> {
  if (!current() || code.hasAttribute(DONE)) return
  const src = code.textContent ?? ''
  const old = code.parentElement?.tagName === 'PRE' ? code.parentElement : code
  if (!src.trim()) return degrade(old, src, '请输入 Mermaid 源码')
  const id = `md-mermaid-${++seq}`
  try {
    const mermaid = await loadMermaid()
    if (waitForIdle) await waitForIdle(current)
    if (!current()) return
    const { svg, bindFunctions } = await mermaid.render(id, src.trim())
    // 加载库和生成 SVG 都可能跨过一次新的中文组字。替换源码框前再次等待，
    // 再核对挂载实例，避免候选窗口下方的段落在组字中换位。
    if (waitForIdle) await waitForIdle(current)
    if (!current()) return
    const box = document.createElement('div')
    box.className = 'md-mermaid'
    box.setAttribute(DONE, '1')
    const src0 = old.getAttribute('data-src')
    if (src0) box.setAttribute('data-src', src0)
    box.innerHTML = svg
    old.replaceWith(box)
    bindFunctions?.(box)
    onPreview?.(box)
  } catch (err) {
    // mermaid 只在成功路径清理临时元素，出错时会把它留在 body 里。
    document.getElementById(`d${id}`)?.remove()
    if (waitForIdle) await waitForIdle(current)
    if (current()) degrade(old, src, err)
  }
}

/**
 * 自检：在浏览器里跑真实断言，返回可读结果（多行，`\n` 分隔）。
 */
export async function runDiagramSelfTest(): Promise<string> {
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

  // 1. 合法 mermaid → SVG
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD;\nA-->B;\n</code></pre>'
    let threw = ''
    try {
      await renderDiagrams(root)
    } catch (e) {
      threw = String(e)
    }
    const box = root.querySelector('.md-mermaid')
    const hasSvg = !!box?.querySelector('svg')
    check(
      '合法 mermaid（graph TD; A-->B;）',
      '不抛异常，渲染出 .md-mermaid 里的 <svg>',
      `异常=${threw || '无'}｜.md-mermaid=${box !== null}｜svg=${hasSvg}`,
      threw === '' && hasSvg,
    )
  }

  // 2. 非法 mermaid → 降级（保留原文 + 错误提示）
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD; A--</code></pre>'
    let threw = ''
    try {
      await renderDiagrams(root)
    } catch (e) {
      threw = String(e)
    }
    const box = root.querySelector('.md-mermaid-error')
    const kept = (root.textContent ?? '').includes('A--')
    check(
      '非法 mermaid（graph TD; A--）',
      '不抛异常，降级成 .md-mermaid-error 且保留原文',
      `异常=${threw || '无'}｜.md-mermaid-error=${box !== null}｜保留原文=${kept}`,
      threw === '' && !!box && kept,
    )
  }

  // 3. 没有图表 → 原样不动
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-js">console.log(1)</code></pre>'
    const before = root.innerHTML
    await renderDiagrams(root)
    check(
      '无图表的普通代码块',
      '渲染前后 HTML 一字不差',
      `前=${before}｜后=${root.innerHTML}`,
      before === root.innerHTML,
    )
  }

  // 4. 幂等：重复调用不重复渲染
  {
    const root = document.createElement('div')
    root.innerHTML = '<pre><code class="language-mermaid">graph TD;\nA-->B;\n</code></pre>'
    await renderDiagrams(root)
    const n1 = root.querySelectorAll('.md-mermaid').length
    await renderDiagrams(root)
    const n2 = root.querySelectorAll('.md-mermaid').length
    check(
      '重复调用不重复渲染',
      '两次调用后 .md-mermaid 都只有 1 个',
      `${n1} → ${n2}`,
      n1 === 1 && n2 === 1,
    )
  }

  // 5. mermaid 临时元素没有残留（出错时 mermaid 自己不清理）
  {
    const left = document.querySelectorAll('[id^="dmd-mermaid-"]').length
    check(
      'mermaid 临时元素没有残留',
      'document 里没有 id 以 dmd-mermaid- 开头的临时 div',
      `残留=${left}`,
      left === 0,
    )
  }

  lines.push('')
  lines.push(
    pass === total
      ? `图表自检 ${pass}/${total} 通过`
      : `图表自检 ${pass}/${total} 未全部通过`,
  )
  return lines.join('\n')
}
