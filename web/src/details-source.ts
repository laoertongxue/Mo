/**
 * `<details>` 展开/闭合写回 Markdown 源码（纯字符串工具，无 DOM 依赖）。
 *
 * 用户切换 `<details>` 时把开标签上的 `open` 布尔属性写进块源码（add/remove），
 * 其它属性、空白、大小写原样保留；Rust 重渲染后源码就是真相（可撤销/可持久/重开保持）。
 *
 * 源码扫描按 HTML/Markdown 语义跳过「不是真开标签」的字面：
 * - HTML 注释 `<!-- ... -->`、CDATA/声明；
 * - fenced code（``` / ~~~，可含空行）；
 * - 行内代码跨度（`...`，含 ``...`` 等任意等长反引号）；
 * - 其它标签（含其引号属性值里的 `<details>`；`<script>/<style>/<textarea>/<title>` 整段原文跳过）。
 * 剩下的真实 `<details ...>` 开标签按源码顺序返回；DOM `querySelectorAll('details')` 的文档序（先外后内）
 * 与之一一对应——多个/嵌套 details 按这个序号匹配。
 */

export type DetailsTag = {
  /** 开标签在源码中的区间 [start, end)（`<` 到 `>`）。 */
  start: number
  end: number
  /** 标签名结束位置（`<details` 之后）。 */
  nameEnd: number
  /** 是否已有 `open` 布尔属性（属性名大小写不敏感；`data-open` 不算）。 */
  hasOpenAttr: boolean
  /** `open` 属性名起点；没有时为 -1。 */
  attrStart: number
  /** `open` 属性（含值）终点；没有时为 -1。 */
  attrEnd: number
}

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f'

/** 行首（最多 3 空格缩进）的 fenced code 区间 [start,end)；未闭合围栏到 EOF。 */
function fencedRanges(src: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let fence: { ch: string; len: number; start: number } | null = null
  let i = 0
  while (i < src.length) {
    const nl = src.indexOf('\n', i)
    const lineEnd = nl < 0 ? src.length : nl
    const line = src.slice(i, lineEnd).replace(/\r$/, '')
    if (fence) {
      const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len) {
        out.push([fence.start, nl < 0 ? src.length : nl + 1])
        fence = null
      }
    } else {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      // 反引号围栏的 info string 不能含反引号（`` `inline` `` 不是围栏）。
      if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) {
        fence = { ch: m[1]![0]!, len: m[1]!.length, start: i }
      }
    }
    if (nl < 0) break
    i = nl + 1
  }
  if (fence) out.push([fence.start, src.length])
  return out
}

/** 找与开标签配对的 `>`（引号内的 `>` 不算）；返回 `>` 后一位，未闭合 -1。 */
function findTagEnd(src: string, from: number): number {
  let quote = ''
  for (let i = from; i < src.length; i++) {
    const c = src[i]!
    if (quote) {
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === '>') return i + 1
  }
  return -1
}

/** 从开反引号 run 之后找等长的闭合 run；跨空行（段落/块边界）视为没有闭合。 */
function codeSpanClose(src: string, from: number, n: number): number {
  let j = from
  while (j < src.length) {
    const c = src[j]!
    if (c === '`') {
      let k = 0
      while (src[j + k] === '`') k++
      if (k === n) return j
      j += k
      continue
    }
    if (c === '\n') {
      let k = j + 1
      while (k < src.length && (src[k] === ' ' || src[k] === '\t' || src[k] === '\r')) k++
      if (k < src.length && src[k] === '\n') return -1
    }
    j++
  }
  return -1
}

function parseDetailsTag(src: string, start: number, nameEnd: number, end: number): DetailsTag {
  let i = nameEnd
  // 自闭合 `<details open/>`：属性区止于 `/` 前。
  const closeAt = src[end - 2] === '/' ? end - 2 : end - 1
  let hasOpenAttr = false
  let attrStart = -1
  let attrEnd = -1
  while (i < closeAt) {
    while (i < closeAt && isWs(src[i]!)) i++
    if (i >= closeAt) break
    if (src[i] === '/') {
      i++
      continue
    }
    const ns = i
    while (i < closeAt && !isWs(src[i]!) && src[i] !== '=' && src[i] !== '/' && src[i] !== '>') i++
    const ne = i
    if (ne === ns) {
      i++
      continue
    }
    const name = src.slice(ns, ne).toLowerCase()
    while (i < closeAt && isWs(src[i]!)) i++
    let ve = ne
    if (src[i] === '=' && i < closeAt) {
      i++
      while (i < closeAt && isWs(src[i]!)) i++
      const q = src[i]
      if (q === '"' || q === "'") {
        i++
        while (i < closeAt && src[i] !== q) i++
        if (i < closeAt) i++
        ve = i
      } else {
        while (i < closeAt && !isWs(src[i]!) && src[i] !== '>') i++
        ve = i
      }
    }
    if (name === 'open' && !hasOpenAttr) {
      hasOpenAttr = true
      attrStart = ns
      attrEnd = ve
    }
  }
  return { start, end, nameEnd, hasOpenAttr, attrStart, attrEnd }
}

/** 源码里真实存在的 `<details ...>` 开标签（按文档序、先外后内；跳过注释/围栏/行内代码/属性字面）。 */
export function scanDetailsTags(src: string): DetailsTag[] {
  const tags: DetailsTag[] = []
  const fences = fencedRanges(src)
  let fi = 0
  let i = 0
  while (i < src.length) {
    while (fi < fences.length && fences[fi]![1] <= i) fi++
    if (fi < fences.length && fences[fi]![0] <= i && i < fences[fi]![1]) {
      i = fences[fi]![1]
      continue
    }
    const c = src[i]!
    // Markdown 反斜杠转义：`\<details>` 是字面文本，不是开标签（`\\<details>` 的第二个反斜杠被转义后才算标签）。
    if (c === '\\' && i + 1 < src.length && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(src[i + 1]!)) {
      i += 2
      continue
    }
    if (c === '<') {
      if (src.startsWith('<!--', i)) {
        const e = src.indexOf('-->', i + 4)
        i = e < 0 ? src.length : e + 3
        continue
      }
      if (src.startsWith('<![CDATA[', i)) {
        const e = src.indexOf(']]>', i + 9)
        i = e < 0 ? src.length : e + 3
        continue
      }
      if (src[i + 1] === '!' || src[i + 1] === '?') {
        const e = findTagEnd(src, i + 2)
        i = e < 0 ? i + 2 : e
        continue
      }
      const closing = src[i + 1] === '/'
      const nameStart = i + (closing ? 2 : 1)
      const m = /^[A-Za-z][A-Za-z0-9:-]*/.exec(src.slice(nameStart, nameStart + 64))
      if (m) {
        const name = m[0].toLowerCase()
        const nameEnd = nameStart + m[0].length
        const nxt = src[nameEnd]
        if (nxt !== undefined && !/[\s/>]/.test(nxt)) {
          i = nameEnd
          continue
        }
        const end = findTagEnd(src, nameEnd)
        if (end < 0) {
          i = nameEnd
          continue
        }
        if (!closing) {
          if (name === 'details') {
            tags.push(parseDetailsTag(src, i, nameEnd, end))
          } else if (RAW_TEXT_TAGS.has(name)) {
            const re = new RegExp(`</${name}\\s*>`, 'ig')
            re.lastIndex = end
            const mm = re.exec(src)
            i = mm ? mm.index + mm[0].length : src.length
            continue
          }
        }
        i = end
        continue
      }
      i++
      continue
    }
    if (c === '`') {
      let n = 0
      while (src[i + n] === '`') n++
      const close = codeSpanClose(src, i + n, n)
      i = close >= 0 ? close + n : i + n
      continue
    }
    i++
  }
  return tags
}

/**
 * 把第 `ord` 个真实 `<details>` 开标签写成 `open`（true=加 `open`，false=删 `open`）。
 * 返回新源码；找不到该序号返回 null；已经是目标状态返回原字符串（调用方据此短路，不发空 edit）。
 */
export function setDetailsOpenInSource(src: string, ord: number, open: boolean): string | null {
  const tags = scanDetailsTags(src)
  const t = tags[ord]
  if (!t) return null
  if (open) {
    if (t.hasOpenAttr) return src
    // 插在标签名之后：`<details class=x>` → `<details open class=x>`；其余属性/空白原样保留。
    return `${src.slice(0, t.nameEnd)} open${src.slice(t.nameEnd)}`
  }
  if (!t.hasOpenAttr) return src
  // 删 `open` 属性连同它前面的空白；若其后到 `>`/`/>` 只剩空白则一并吸收，避免 `<details  >`。
  let s = t.attrStart
  while (s > t.nameEnd && isWs(src[s - 1]!)) s--
  let e = t.attrEnd
  let j = e
  while (j < t.end - 1 && isWs(src[j]!)) j++
  const selfClose = src[t.end - 2] === '/'
  const closeAt = selfClose ? t.end - 2 : t.end - 1
  if (j === closeAt) e = j
  return src.slice(0, s) + src.slice(e)
}

/**
 * 写回 `open` 后把光标映射到新源码的保守位置（整块替换 edit 默认会把 caret 放到块尾）：
 * - 光标在标签之前：不动；
 * - 光标在标签之后：随属性增删整体平移 delta（` open` 5 个 UTF-16 unit）；
 * - 光标恰好落在开标签里：夹到新标签末尾。
 * 只用于「本次仅改了该 details 开标签」的场景（`setDetailsOpenInSource` 保证）。
 */
export function detailsCaretAfter(oldSrc: string, newSrc: string, ord: number, caret: number): number {
  const o = scanDetailsTags(oldSrc)[ord]
  const n = scanDetailsTags(newSrc)[ord]
  if (!o || !n) return Math.max(0, Math.min(caret, newSrc.length))
  if (caret <= o.start) return caret
  if (caret >= o.end) return Math.max(0, Math.min(caret + (newSrc.length - oldSrc.length), newSrc.length))
  return n.end
}
