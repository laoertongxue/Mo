/** 把文本里的 `==高亮==` 拆开。标记本身不进可见字。 */
import { decodeEntityAt } from './caret-project.ts'

export type EqPiece = { kind: 'text'; text: string } | { kind: 'mark'; full: string; inner: string }

export function splitEq(text: string): EqPiece[] {
  const re = /==([^=\n]+?)==/g
  const out: EqPiece[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    out.push({ kind: 'mark', full: m[0], inner: m[1] })
    last = m.index + m[0].length
  }
  if (last === 0) return [{ kind: 'text', text }]
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

export type EqSpan = { start: number; end: number; inner: string }

function skipQuotedParen(src: string, open: number): number {
  let i = open + 1
  let depth = 1
  let quote = ''
  while (i < src.length) {
    const c = src[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (quote) {
      if (c === quote) quote = ''
      i++
      continue
    }
    if ((c === '"' || c === "'") && i > open + 1 && /\s/.test(src[i - 1]!)) {
      quote = c
      i++
      continue
    }
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return -1
}

function skipBracket(src: string, open: number): number {
  let i = open + 1
  let depth = 1
  while (i < src.length) {
    const c = src[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '`') {
      let n = 0
      while (src[i + n] === '`') n++
      let j = i + n
      let close = -1
      while (j < src.length) {
        if (src[j] === '`') {
          let k = 0
          while (src[j + k] === '`') k++
          if (k === n) {
            close = j
            break
          }
          j += k
        } else j++
      }
      i = close < 0 ? i + n : close + n
      continue
    }
    if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return -1
}

type Occurrence = EqSpan & { literal: boolean }

/** 保留转义/实体产生的同名字面量，按出现顺序和 DOM 匹配。 */
export function inlineOccurrences(src: string, kind: 'eq' | 'wiki'): Occurrence[] {
  const spans: Occurrence[] = []
  const dollars = /\$\$[^\s$][^$\n]*?(?<=\S)\$\$|\$[^\s$][^$\n]*?(?<=\S)\$/y
  const wiki = /\[\[[^\[\]\n]+\]\]/y
  const protectedTag = /<(code|pre|script|style|svg|mark)(?=[\s>])/iy
  const pattern = kind === 'eq' ? /==([^=\n]+?)==/g : /\[\[([^\[\]\n]+)\]\]/g
  let from = 0
  function flush(to: number, next: number) {
    const base = from
    from = next
    const raw = src.slice(base, to)
    if (!raw.includes(kind === 'eq' ? '=' : '[') && !raw.includes('&')) return
    // 仅解码可见字符，不折叠语法。边界数组将 UTF-16 偏移还原到原始块。
    const offsets = [base]
    let text = ''
    for (let p = base; p < to;) {
      let value = src[p++]!
      if (value === '\\' && p < to && /[!-/:-@\[-`{-~]/.test(src[p]!)) value = src[p++]!
      else if (value === '&') {
        const entity = decodeEntityAt(src, p - 1)
        if (entity && entity.end <= to) {
          value = entity.text
          p = entity.end
        }
      }
      text += value
      for (let u = 0; u < value.length; u++) offsets.push(p)
    }
    for (const m of text.matchAll(pattern)) {
      const start = offsets[m.index]!
      const end = offsets[m.index + m[0].length]!
      const literal = offsets[m.index + 2]! - start !== 2 || end - offsets[m.index + m[0].length - 2]! !== 2
      if (kind === 'eq' && (!m[1]!.trim() || /[<>`*_~\[\]]/.test(src.slice(start, end).replace(/\\./g, '')))) continue
      spans.push({ start, end, inner: m[1]!, literal })
    }
  }
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]!
    if (ch === '\\') {
      i += 2
      continue
    }
    if (kind === 'eq' && src.startsWith('[[', i)) {
      wiki.lastIndex = i
      if (wiki.test(src)) {
        flush(i, wiki.lastIndex)
        i = wiki.lastIndex
        continue
      }
    }
    if (ch === '$') {
      dollars.lastIndex = i
      const math = dollars.exec(src)
      if (math) {
        flush(i, dollars.lastIndex)
        i = dollars.lastIndex
        continue
      }
    }
    if (ch === '`') {
      let run = 0
      while (src[i + run] === '`') run++
      let j = i + run
      let close = -1
      while (j < n) {
        if (src[j] === '`') {
          let k = 0
          while (src[j + k] === '`') k++
          if (k === run) {
            close = j
            break
          }
          j += k
        } else j++
      }
      if (close >= 0) flush(i, close + run)
      i = close < 0 ? i + run : close + run
      continue
    }
    if (ch === '<') {
      if (src.startsWith('<!--', i)) {
        const e = src.indexOf('-->', i + 4)
        if (e >= 0) flush(i, e + 3)
        i = e < 0 ? i + 1 : e + 3
        continue
      }
      // HTML 标签 / 自动链接：尖括号整段跳过（标签内引号 > 不提前结束）
      let k = i + 1
      let quote = ''
      while (k < n) {
        const c = src[k]!
        if (quote) {
          if (c === quote) quote = ''
        } else if ((c === '"' || c === "'") && k > i + 1 && /\s/.test(src[k - 1]!)) {
          quote = c
        } else if (c === '>') {
          k++
          break
        } else if (c === '<' || c === '\n') break
        k++
      }
      if (k > i + 1 && src[k - 1] === '>') {
        // 原生 HTML 代码示例也不参与后续正文的同名匹配。
        protectedTag.lastIndex = i
        const tag = protectedTag.exec(src)?.[1]
        if (tag && !src.startsWith('/>', k - 2) && (kind === 'eq' || tag.toLowerCase() !== 'mark')) {
          const closing = new RegExp(`</${tag}\\s*>`, 'ig')
          closing.lastIndex = k
          if (closing.test(src)) k = closing.lastIndex
        }
        flush(i, k)
        i = k
        continue
      }
      i++
      continue
    }
    if (ch === '!' && src[i + 1] === '[') {
      const close = skipBracket(src, i + 1)
      if (close > 0) {
        let end = close
        if (src[end] === '(') {
          const pc = skipQuotedParen(src, end)
          if (pc > 0) end = pc
        } else if (src[end] === '[') {
          const rc = skipBracket(src, end)
          if (rc > 0) end = rc
        }
        flush(i, end)
        i = end
        continue
      }
      i++
      continue
    }
    if (ch === ']' && src[i + 1] === '(') {
      const pc = skipQuotedParen(src, i + 1)
      if (pc > 0) {
        flush(i, pc)
        i = pc
        continue
      }
      i++
      continue
    }
    if (ch === ']' && src[i + 1] === '[' && src[i + 2] !== '[') {
      const rc = skipBracket(src, i + 1)
      if (rc > 0) {
        flush(i, rc)
        i = rc
        continue
      }
      i++
      continue
    }
    i++
  }
  flush(n, n)
  return spans
}

export function scanEqSpans(src: string): EqSpan[] {
  return inlineOccurrences(src, 'eq').filter(s => !s.literal).map(({ start, end, inner }) => ({ start, end, inner }))
}

type Range = { s: number; e: number }

export function dataSrcRange(el: Element | null, root: HTMLElement): Range {
  let cur: Element | null = el
  while (cur) {
    const v = cur.getAttribute('data-src')
    if (v) {
      const k = v.indexOf(':')
      if (k > 0) {
        const s = Number(v.slice(0, k))
        const e = Number(v.slice(k + 1))
        if (Number.isFinite(s) && Number.isFinite(e)) return { s, e }
      }
    }
    if (cur === root) break
    cur = cur.parentElement
  }
  return { s: 0, e: Number.MAX_SAFE_INTEGER }
}

const eqSkip = '.toc-live, .md-wikilink, code, pre, mark, .katex, .md-math, .md-math-display, .md-mark, .md-fm, .md-mermaid, svg, script, style, [data-math-style]'

/** 在已渲染的块里收起 `==`。`data-src` 覆盖整段标记（含实体/转义写法），光标映射不用改源码。 */
export function foldEqIn(root: HTMLElement, src: string): void {
  if (!src) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const texts: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text)
    for (const text of texts) {
      if (text.parentElement?.closest(eqSkip)) continue
      const parts = splitEq(text.data)
      if (parts.length === 1 && parts[0]?.kind === 'text') continue
      text.replaceWith(...parts.map(part => {
        if (part.kind === 'text') return part.text
        const mark = document.createElement('mark')
        mark.textContent = part.inner
        return mark
      }))
    }
    return
  }
  if (!src.includes('==')) return
  const done = new Set(Array.from(root.querySelectorAll('mark[data-src]'), mark => mark.getAttribute('data-src')))
  const spans = inlineOccurrences(src, 'eq').filter(sp => !done.has(`${sp.start}:${sp.end}`))
  if (!spans.length) return
  const nodes: Text[] = []
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let n: Node | null
  while ((n = w.nextNode())) nodes.push(n as Text)
  let si = 0

  for (const node of nodes) {
    const parent = node.parentElement
    if (!parent || parent.closest(eqSkip)) continue
    const range = dataSrcRange(parent, root)
    while (si < spans.length && spans[si]!.start < range.s) si++
    if (si >= spans.length || spans[si]!.start >= range.e) continue
    const data = node.data
    const pieces: (string | HTMLElement)[] = []
    let last = 0
    let search = 0
    let changed = false
    while (si < spans.length && spans[si]!.start < range.e) {
      const sp = spans[si]!
      if (sp.end > range.e) {
        si++
        continue
      }
      // DOM 节点里高亮仍以字面 `==inner==` 存在（实体解码后的可见 inner）；按字面找，不误伤同名正文。
      const full = `==${sp.inner}==`
      const at = data.indexOf(full, search)
      if (at < 0) break
      search = at + full.length
      if (sp.literal) {
        si++
        continue
      }
      if (at > last) pieces.push(data.slice(last, at))
      const mark = document.createElement('mark')
      mark.setAttribute('data-src', `${sp.start}:${sp.end}`)
      mark.textContent = sp.inner
      pieces.push(mark)
      last = at + full.length
      changed = true
      si++
    }
    if (!changed) continue
    if (last < data.length) pieces.push(data.slice(last))
    const frag = document.createDocumentFragment()
    for (const p of pieces) {
      if (typeof p === 'string') {
        if (p) frag.append(document.createTextNode(p))
      } else frag.append(p)
    }
    node.replaceWith(frag)
  }
}
