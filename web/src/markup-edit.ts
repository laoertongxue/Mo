import { attribute, referenceImage, mapImages, setImageAttr, escapeImageAttr } from './editor/image-tools.ts'
/** 表格与图片的单次源码改写。整块仍是一块。 */

// shortcut: 表格操作支持顶层/引用/列表容器内表与多/嵌套 raw HTML 表；其余块级容器（details/div 包裹的 Markdown 表）不在范围内。
const MO_COLS_RE = /^<!--\s*mo-cols:\s*([\d,\s]+?)\s*-->$/

/** 一行按容器前缀（引用 `>`、列表 marker、缩进）拆开：表格内容从 prefix 之后开始。 */
function splitContainerPrefix(line: string): {
  prefix: string
  content: string
  quote: boolean
  list: boolean
  lead: number
} {
  let i = 0
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
  const lead = i
  let quote = false
  let list = false
  let prefixEnd = i
  // 引用 `>` 与列表 marker 可交替嵌套（`> > `、`> - `、`- - `）；缩进/前缀都属于容器，不是表格内容。
  for (;;) {
    let progressed = false
    while (i < line.length && line[i] === '>') {
      quote = true
      i++
      if (line[i] === ' ' || line[i] === '\t') i++
      while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
      prefixEnd = i
      progressed = true
    }
    const marker = /^(?:[-+*]|\d+[.)])[ \t]+/.exec(line.slice(i))
    if (marker && line.slice(i + marker[0].length).trim() !== '') {
      list = true
      i += marker[0].length
      prefixEnd = i
      progressed = true
      continue
    }
    if (!progressed) break
    if (line[i] !== '>' && !/^(?:[-+*]|\d+[.)])[ \t]+/.test(line.slice(i))) break
  }
  return { prefix: line.slice(0, prefixEnd), content: line.slice(prefixEnd), quote, list, lead }
}

type SrcLine = {
  index: number
  start: number
  end: number
  raw: string
  prefix: string
  content: string
  quote: boolean
  list: boolean
  lead: number
}

function srcLines(src: string): SrcLine[] {
  const parts = src.split('\n')
  const out: SrcLine[] = []
  let off = 0
  for (const p of parts) {
    const raw = p.endsWith('\r') ? p.slice(0, -1) : p
    const sp = splitContainerPrefix(raw)
    out.push({ index: out.length, start: off, end: off + raw.length, raw, ...sp })
    off += p.length + 1
  }
  return out
}

function eolOf(src: string): string {
  return src.includes('\r\n') ? '\r\n' : '\n'
}

function isContainerLines(lines: SrcLine[]): boolean {
  const first = lines.find((l) => l.raw.trim() !== '')
  return !!first && first.lead <= 3 && (first.quote || first.list)
}

/** 容器块内 fenced code 行（表格/HTML 表若落在代码围栏里不是表格）。 */
function fenceMask(lines: SrcLine[]): boolean[] {
  const out = new Array<boolean>(lines.length).fill(false)
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i]!.content.trim()
    if (fence) {
      out[i] = true
      if (c.startsWith(fence)) fence = ''
    } else {
      const m = /^(`{3,}|~{3,})/.exec(c)
      if (m) {
        fence = m[1]!
        out[i] = true
      }
    }
  }
  return out
}

/** 前面是否有奇数个反斜杠：`\|` 被转义，`\\|` 不是。 */
function escapedAt(s: string, i: number): boolean {
  let n = 0
  while (i - 1 - n >= 0 && s[i - 1 - n] === '\\') n++
  return n % 2 === 1
}

/**
 * 一行表格的单元格区间：兼容 GFM 可选的首/尾竖线（`a | b | c` 与 `| a | b | c |` 都合法）。
 * 返回的 start/end 保留格内前后空格（插入光标/合并时再 trim）。
 * `\|`（奇数个反斜杠）是格内字面竖线，不参与分列；`\\|` 仍是分隔符。
 */
function rowCellRanges(line: string): { start: number; end: number }[] {
  const cuts: number[] = []
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && !escapedAt(line, i)) cuts.push(i)
  }
  if (!cuts.length) return [{ start: 0, end: line.length }]
  const first = line.length - line.trimStart().length
  const last = line.trimEnd().length - 1
  let lo = 0
  let hi = cuts.length
  if (cuts[0] === first) lo = 1
  if (cuts[cuts.length - 1] === last) hi = cuts.length - 1
  if (hi < lo) return []
  const segs: { start: number; end: number }[] = []
  let segStart = lo === 1 ? cuts[0]! + 1 : 0
  for (let k = lo; k < hi; k++) {
    segs.push({ start: segStart, end: cuts[k]! })
    segStart = cuts[k]! + 1
  }
  const end = hi < cuts.length ? cuts[hi]! : line.length
  segs.push({ start: segStart, end })
  return segs
}

function outerPipes(line: string): { left: boolean; right: boolean } {
  const first = line.length - line.trimStart().length
  const trimmed = line.trimEnd()
  const last = trimmed.length - 1
  return {
    left: first < line.length && line[first] === '|' && !escapedAt(line, first),
    right: last >= 0 && trimmed[last] === '|' && !escapedAt(trimmed, last),
  }
}

/** 单元格内容起点：跳过格内前导空白；空白格落在内容区末尾（仍在格内）。 */
function contentStart(src: string, start: number, end: number): number {
  let i = Math.max(0, Math.min(start, src.length))
  const stop = Math.max(i, Math.min(end, src.length))
  while (i < stop && /\s/.test(src[i]!)) i++
  return i
}

function isSep(line: string): boolean {
  if (!line.includes('|')) return false
  const cells = rowCellRanges(line).map((r) => line.slice(r.start, r.end).trim())
  // GFM 分隔格允许 1 个及以上 `-`（含对齐冒号）；每格都必须匹配，不能只看行里出现过 `---`（F-02）。
  return cells.length > 0 && cells.every((t) => /^:?-+:?$/.test(t))
}

// ---------------------------------------------------------------------------
// 多/嵌套 raw HTML 表：depth-aware 解析（块内原始偏移；容器前缀留在字符串里，扫描标签天然跳过）
// ---------------------------------------------------------------------------

type HtmlCellInfo = {
  tag: string
  attrs: string
  row: number
  cellIndex: number
  start: number
  openEnd: number
  closeStart: number
  end: number
  contentStart: number
  contentEnd: number
  colspan: number
  rowspan: number
  col: number
}

type HtmlRowInfo = {
  index: number
  start: number
  openEnd: number
  closeStart: number
  end: number
  cells: HtmlCellInfo[]
}

type HtmlColgroupInfo = {
  start: number
  openEnd: number
  closeStart: number
  end: number
  cols: { start: number; end: number }[]
}

export type HtmlTableInfo = {
  index: number
  parent: number
  openStart: number
  openEnd: number
  closeStart: number
  closeEnd: number
  cols: number
  rows: HtmlRowInfo[]
  colgroup: HtmlColgroupInfo | null
  lastTbodyClose: number | null
  container: boolean
}

type MdRow = {
  lineIndex: number
  line: SrcLine
  contentStart: number
  cells: { start: number; end: number }[]
  sep: boolean
}

type MdRegion = {
  rows: MdRow[]
  headerIndex: number
  lastIndex: number
  container: boolean
  firstPrefix: string
  contPrefix: string
  lines: SrcLine[]
  eol: string
}

function mdRegions(src: string): MdRegion[] {
  const lines = srcLines(src)
  const firstNonEmpty = lines.find((l) => l.raw.trim() !== '')
  if (!firstNonEmpty) return []
  const container = isContainerLines(lines)
  const fenced = fenceMask(lines)
  const regs: MdRegion[] = []
  for (let h = 0; h < lines.length - 1; h++) {
    if (fenced[h] || fenced[h + 1]) continue
    const hl = lines[h]!
    if (!hl.content.includes('|')) continue
    if (!container && h !== firstNonEmpty.index) continue
    if (!container && (hl.lead > 3 || hl.quote || hl.list)) continue
    const sl = lines[h + 1]!
    if (!isSep(sl.content)) continue
    if (!container && (sl.lead > 3 || sl.quote || sl.list)) continue
    const hc = rowCellRanges(hl.content).length
    const sc = rowCellRanges(sl.content).length
    if (hc === 0 || hc !== sc) continue
    let end = h + 1
    for (let j = h + 2; j < lines.length; j++) {
      const l = lines[j]!
      if (fenced[j] || !l.content.includes('|')) break
      if (container) {
        // 续行必须是同一容器项的缩进/引用续行：新列表项、另一层引用都结束本表。
        if (l.list || l.quote !== hl.quote) break
      } else if (l.lead > 3 || l.quote || l.list) break
      end = j
    }
    const rows: MdRow[] = []
    for (let k = h; k <= end; k++) {
      const l = lines[k]!
      const contentStartPos = l.start + l.prefix.length
      const cells = rowCellRanges(l.content).map((r) => ({
        start: contentStartPos + r.start,
        end: contentStartPos + r.end,
      }))
      rows.push({ lineIndex: k, line: l, contentStart: contentStartPos, cells, sep: k === h + 1 })
    }
    regs.push({
      rows,
      headerIndex: h,
      lastIndex: end,
      container,
      firstPrefix: hl.prefix,
      contPrefix: sl.prefix,
      lines,
      eol: eolOf(src),
    })
    h = end
  }
  return regs
}

type TagTok = { start: number; end: number; text: string; name: string; closing: boolean; selfClosing: boolean }

function nextTag(src: string, from: number): TagTok | null {
  let i = from
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) return null
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4)
      if (e < 0) return null
      i = e + 3
      continue
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt + 9)
      if (e < 0) return null
      i = e + 3
      continue
    }
    const nxt = src[lt + 1] ?? ''
    if (nxt === '!' || nxt === '?') {
      const e = src.indexOf('>', lt + 2)
      if (e < 0) return null
      i = e + 1
      continue
    }
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)/.exec(src.slice(lt, lt + 64))
    if (!m) {
      i = lt + 1
      continue
    }
    let j = lt + m[0].length
    let q = ''
    while (j < src.length) {
      const c = src[j]!
      if (q) {
        if (c === q) q = ''
      } else if (c === '"' || c === "'") q = c
      else if (c === '>') break
      j++
    }
    if (j >= src.length) return null
    const name = m[2]!.toLowerCase()
    const closing = m[1] === '/'
    if (!closing && (name === 'script' || name === 'style' || name === 'textarea' || name === 'title')) {
      const lower = src.slice(j + 1).toLowerCase()
      const hit = new RegExp(`</${name}\\b`).exec(lower)
      if (hit) {
        i = j + 1 + hit.index
        continue
      }
      return null
    }
    const text = src.slice(lt, j + 1)
    return { start: lt, end: j + 1, text, name, closing, selfClosing: /\/\s*>$/.test(text) }
  }
  return null
}

type HtmlFrame = {
  table: HtmlTableInfo
  currentRow: HtmlRowInfo | null
  currentCell: HtmlCellInfo | null
  col: number
  carry: number[]
}

/** 自动补闭合（HTML 可选结束标签）：行尾回退到 next 标签前的最后一个非空白字符。 */
function trimRowEnd(src: string, pos: number, min: number): number {
  let p = Math.max(min, Math.min(pos, src.length))
  while (p > min && /\s/.test(src[p - 1]!)) p--
  return p
}

/** 收束当前行（含未闭合的格/行）：显式 `</tr>` 用 closeStart=tok.start、end=tok.end；自动闭合只到内容尾。 */
function finishRow(fr: HtmlFrame, closeStart: number, end: number): void {
  const row = fr.currentRow
  if (!row) return
  const cell = fr.currentCell
  if (cell) {
    cell.closeStart = closeStart
    cell.contentEnd = closeStart
    cell.end = closeStart
    fr.currentCell = null
  }
  row.closeStart = closeStart
  row.end = end
  const next: number[] = []
  for (const c of row.cells) {
    if (c.rowspan > 1) for (let k = 0; k < c.colspan; k++) next[c.col + k] = Math.max(next[c.col + k] ?? 0, c.rowspan - 1)
  }
  for (let c = 0; c < fr.carry.length; c++) {
    const n = fr.carry[c] ?? 0
    if (n > 1) next[c] = Math.max(next[c] ?? 0, n - 1)
  }
  fr.carry = next
  fr.table.rows.push(row)
  fr.currentRow = null
  fr.currentCell = null
}

function parseHtmlTablesAll(src: string): HtmlTableInfo[] {
  const tables: HtmlTableInfo[] = []
  const stack: HtmlFrame[] = []
  let tok = nextTag(src, 0)
  while (tok) {
    const name = tok.name
    const top = stack[stack.length - 1]
    if (name === 'table' && !tok.closing) {
      const info: HtmlTableInfo = {
        index: tables.length,
        parent: top ? top.table.index : -1,
        openStart: tok.start,
        openEnd: tok.end,
        closeStart: -1,
        closeEnd: -1,
        cols: 0,
        rows: [],
        colgroup: null,
        lastTbodyClose: null,
        container: false,
      }
      tables.push(info)
      stack.push({ table: info, currentRow: null, currentCell: null, col: 0, carry: [] })
    } else if (name === 'table' && tok.closing) {
      if (stack.length) {
        const fr = stack.pop()!
        // 省略可选闭合标签：`</table>` 前自动收束未闭合的格/行（保留行内内容，不把它们丢掉）。
        if (fr.currentRow) finishRow(fr, tok.start, trimRowEnd(src, tok.start, fr.currentRow.start))
        fr.table.closeStart = tok.start
        fr.table.closeEnd = tok.end
        fr.table.cols = Math.max(1, fr.table.cols)
      }
    } else if (top) {
      if (name === 'colgroup' && !tok.closing) {
        if (!top.currentRow && !top.currentCell) {
          top.table.colgroup = { start: tok.start, openEnd: tok.end, closeStart: -1, end: -1, cols: [] }
        }
      } else if (name === 'colgroup' && tok.closing) {
        const cg = top.table.colgroup
        if (cg && cg.closeStart < 0) {
          cg.closeStart = tok.start
          cg.end = tok.end
        }
      } else if (name === 'col' && !tok.closing) {
        const cg = top.table.colgroup
        if (cg && cg.closeStart < 0) cg.cols.push({ start: tok.start, end: tok.end })
      } else if (name === 'tr' && !tok.closing) {
        // 省略 `</tr>`：下一个 `<tr>` 自动收束上一行（未闭合的格也一并收束）。
        if (top.currentRow) finishRow(top, tok.start, trimRowEnd(src, tok.start, top.currentRow.start))
        top.currentRow = { index: top.table.rows.length, start: tok.start, openEnd: tok.end, closeStart: -1, end: -1, cells: [] }
        top.currentCell = null
        top.col = 0
      } else if (name === 'tr' && tok.closing) {
        if (top.currentRow) finishRow(top, tok.start, tok.end)
      } else if ((name === 'th' || name === 'td') && !tok.closing) {
        // 省略 `</td>`/`</th>`：下一个格/行/表尾标签到来时自动收束当前格。
        if (top.currentCell) {
          const prev = top.currentCell
          prev.closeStart = tok.start
          prev.contentEnd = tok.start
          prev.end = tok.start
          top.currentCell = null
        }
        if (!top.currentRow) {
          top.currentRow = { index: top.table.rows.length, start: tok.start, openEnd: tok.start, closeStart: -1, end: -1, cells: [] }
          top.col = 0
        }
        let col = top.col
        while ((top.carry[col] ?? 0) > 0) col++
        const attrs = tok.text.slice(1 + name.length, tok.text.length - 1)
        const csRaw = Number(/\bcolspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] ?? 1)
        const rsRaw = Number(/\browspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] ?? 1)
        const colspan = Math.max(1, Math.min(64, Number.isFinite(csRaw) ? csRaw : 1))
        const rowspan = Math.max(1, Math.min(64, Number.isFinite(rsRaw) ? rsRaw : 1))
        const cell: HtmlCellInfo = {
          tag: name,
          attrs,
          row: top.currentRow.index,
          cellIndex: top.currentRow.cells.length,
          start: tok.start,
          openEnd: tok.end,
          closeStart: -1,
          end: -1,
          contentStart: tok.end,
          contentEnd: tok.end,
          colspan,
          rowspan,
          col,
        }
        if (tok.selfClosing) {
          cell.closeStart = tok.end
          cell.end = tok.end
        }
        top.currentRow.cells.push(cell)
        top.col = col + colspan
        top.table.cols = Math.max(top.table.cols, top.col)
        top.currentCell = tok.selfClosing ? null : cell
      } else if ((name === 'th' || name === 'td') && tok.closing) {
        const c = top.currentCell
        if (c) {
          c.closeStart = tok.start
          c.contentEnd = tok.start
          c.end = tok.end
          top.currentCell = null
        }
      } else if ((name === 'tbody' || name === 'thead' || name === 'tfoot') && !tok.closing) {
        if (top.currentRow) finishRow(top, tok.start, trimRowEnd(src, tok.start, top.currentRow.start))
      } else if (name === 'tbody' && tok.closing) {
        if (top.currentRow) finishRow(top, tok.start, trimRowEnd(src, tok.start, top.currentRow.start))
        top.table.lastTbodyClose = tok.start
      }
    }
    tok = nextTag(src, tok.end)
  }
  return tables.filter((t) => t.closeEnd > 0 && t.closeStart >= 0)
}

/** 块内受支持的 raw HTML 表（顶层 HTML 块 / 引用列表容器内的 `<table>` 根及其嵌套表），按文档序重编号。 */
function supportedHtmlTables(src: string): HtmlTableInfo[] {
  const tables = parseHtmlTablesAll(src)
  if (!tables.length) return []
  const lines = srcLines(src)
  const first = lines.find((l) => l.raw.trim() !== '')
  if (!first) return []
  const container = isContainerLines(lines)
  let allowed: Set<number>
  if (container) {
    const fenced = fenceMask(lines)
    const roots = new Set<number>()
    for (const t of tables) {
      if (t.parent >= 0) continue
      const line = lines.find((l) => l.start <= t.openStart && t.openStart <= l.end)
      if (!line || fenced[line.index]) continue
      const contentStartPos = line.start + line.prefix.length
      // 容器内只认「整行以 raw <table> 开头」的表根；行内代码/段落里的字面 <table> 不算。
      if (src.slice(contentStartPos, t.openStart).trim() !== '') continue
      roots.add(t.index)
    }
    if (!roots.size) return []
    allowed = new Set<number>()
    const include = (t: HtmlTableInfo): void => {
      allowed.add(t.index)
      for (const c of tables) if (c.parent === t.index) include(c)
    }
    for (const t of tables) if (roots.has(t.index)) include(t)
  } else {
    if (first.lead > 3 || first.quote || first.list) return []
    if (!first.content.startsWith('<')) return []
    if (fenceMask(lines)[first.index]) return []
    allowed = new Set(tables.map((t) => t.index))
  }
  const out: HtmlTableInfo[] = []
  const remap = new Map<number, number>()
  for (const t of tables) {
    if (!allowed.has(t.index)) continue
    const parent = t.parent >= 0 ? remap.get(t.parent) ?? -1 : -1
    const copy: HtmlTableInfo = { ...t, index: out.length, parent, container }
    remap.set(t.index, copy.index)
    out.push(copy)
  }
  return out
}

/** 供 main.ts 做容器 raw HTML 表 `<td>/<th>` 源码映射与多表 wiring：返回每张受支持表的直接行/格及原始偏移。 */
export function htmlTableInfos(src: string): HtmlTableInfo[] {
  return supportedHtmlTables(src)
}


export function isHtmlTable(src: string): boolean {
  return supportedHtmlTables(src).length > 0
}

export function isTable(src: string): boolean {
  return mdRegions(src).length > 0
}

// ---------------------------------------------------------------------------
// 表尾 mo-cols 注释：整行（可容器前缀）、表后空行/多行/多条；单元格/表前不算（F-11）
// ---------------------------------------------------------------------------

type ColsTail = { startLine: number; endLine: number; values: number[] }

function tailCols(lines: SrcLine[], afterLine: number): ColsTail | null {
  let i = afterLine + 1
  let first = -1
  let last = -1
  let values: number[] | null = null
  const container = isContainerLines(lines)
  const quoteDepth = (line: SrcLine) => line.prefix.split('>').length - 1
  const depth = quoteDepth(lines[afterLine]!)
  while (i < lines.length) {
    const l = lines[i]!
    const t = l.content.trim()
    if (t === '') {
      i++
      continue
    }
    // 同一引用或列表块里，表格和注释后还可以有正文、下一张表或新的列表项。
    if (l.list || quoteDepth(l) !== depth || !t.startsWith('<!--')) break
    const start = i
    let joined = t
    while (!joined.includes('-->')) {
      if (i + 1 >= lines.length || lines[i + 1]!.list || quoteDepth(lines[i + 1]!) !== depth) break
      i++
      joined += '\n' + lines[i]!.content.trim()
    }
    const m = MO_COLS_RE.exec(joined.trim())
    if (!m) break
    if (first < 0) first = start
    last = i
    values = m[1]!
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isFinite(n) && n >= 0)
    i++
  }
  if (first < 0 || values == null || (!container && i < lines.length)) return null
  return { startLine: first, endLine: last, values }
}

function htmlTailCols(src: string, info: HtmlTableInfo, lines = srcLines(src)): ColsTail | null {
  const closePos = Math.max(info.closeStart, info.closeEnd - 1)
  let li = lines.findIndex((l) => l.start <= closePos && closePos <= l.end)
  if (li < 0) li = lines.length - 1
  const line = lines[li]
  if (!line) return null
  if (src.slice(info.closeEnd, line.end).trim() !== '') return null
  return tailCols(lines, li)
}

function continuationPrefix(prefix: string): string {
  let out = ''
  let i = 0
  while (i < prefix.length) {
    const ch = prefix[i]!
    if (ch === ' ' || ch === '\t' || ch === '>') {
      out += ch
      i++
      continue
    }
    const m = /^(?:[-+*]|\d+[.)])[ \t]+/.exec(prefix.slice(i))
    if (m) {
      out += ' '.repeat(m[0].length)
      i += m[0].length
      continue
    }
    out += ch
    i++
  }
  return out
}

function htmlCommentPrefix(src: string, info: HtmlTableInfo, lines = srcLines(src)): string {
  if (!isContainerLines(lines)) return ''
  const openLine = lines.find((l) => l.start <= info.openStart && info.openStart <= l.end)
  const closeLine = lines.find((l) => l.start <= info.closeStart && info.closeStart <= l.end)
  if (!openLine || !closeLine) return ''
  if (openLine.index === closeLine.index) return continuationPrefix(openLine.prefix)
  return closeLine.prefix || continuationPrefix(openLine.prefix)
}

// ---------------------------------------------------------------------------
// Markdown 表（顶层 / 引用、列表容器内）：前缀感知读取 + 行级改写
// ---------------------------------------------------------------------------

function mdDataRows(reg: MdRegion): MdRow[] {
  return reg.rows.filter((r) => !r.sep)
}

function mdTargetRegion(src: string, at: number, table?: number): MdRegion | null {
  const regs = mdRegions(src)
  if (!regs.length) return null
  if (table !== undefined) return regs[table] ?? null
  if (regs.length === 1) return regs[0]!
  const hit = regs.find((reg) => reg.rows.some((r) => at >= r.line.start && at <= r.line.end))
  if (hit) return hit
  const idx = tableIndexAt(src, at)
  return idx >= 0 ? regs[idx] ?? null : regs[0]!
}

function regionOfMd(src: string, table = 0): MdRegion | null {
  return mdRegions(src)[table] ?? null
}

function tableOnlyMd(reg: MdRegion): boolean {
  return reg.lines.every((l) => {
    const t = l.content.trim()
    if (!t) return true
    if (l.index >= reg.headerIndex && l.index <= reg.lastIndex) return true
    return t.startsWith('<!--') || t.startsWith('mo-cols:') || t === '-->'
  })
}

/** 复用与 Tab 相同的分格结果。只接受单独成块的 Markdown 表格。 */
export function markdownGrid(src: string) {
  const reg = regionOfMd(src)
  if (!reg || reg.container || !tableOnlyMd(reg)) return null
  return { rows: mdDataRows(reg), separator: reg.rows[1]!, eol: reg.eol }
}

/** 光标所在表索引（HTML 多/嵌套表按最内层包含；Markdown 按区域）。没有表/无法定位返回 -1。 */
export function tableIndexAt(src: string, at: number): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let best: HtmlTableInfo | null = null
    for (const t of tables) {
      if (at >= t.openStart && at <= t.closeEnd) {
        if (!best || t.closeEnd - t.openStart < best.closeEnd - best.openStart) best = t
      }
    }
    if (best) return best.index
    if (tables.length === 1) return 0
    let nearest = tables[0]!
    let dist = Infinity
    for (const t of tables) {
      const d = at < t.openStart ? t.openStart - at : at > t.closeEnd ? at - t.closeEnd : 0
      if (d < dist) {
        dist = d
        nearest = t
      }
    }
    return nearest.index
  }
  const regs = mdRegions(src)
  if (!regs.length) return -1
  for (let i = 0; i < regs.length; i++) {
    const reg = regs[i]!
    const s = reg.rows[0]!.line.start
    const e = reg.rows[reg.rows.length - 1]!.line.end
    if (at >= s && at <= e) return i
  }
  if (regs.length === 1 && tableOnlyMd(regs[0]!)) return 0
  return -1
}

/** 操作目标表解析（与 tableNav 的默认目标一致）：HTML 取包含光标的最内层表，否则最近表；Markdown 取光标所在区域。 */
export function tableTargetAt(src: string, at: number): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const i = tableIndexAt(src, at)
    if (i >= 0) return i
    return at > tables[tables.length - 1]!.closeEnd ? tables.length - 1 : 0
  }
  const regs = mdRegions(src)
  if (!regs.length) return 0
  for (let i = 0; i < regs.length; i++) {
    for (const r of regs[i]!.rows) if (at >= r.line.start && at <= r.line.end) return i
  }
  if (regs.length === 1) return 0
  const last = regs[regs.length - 1]!
  return at > last.rows[last.rows.length - 1]!.line.end ? regs.length - 1 : 0
}

export function tableRowCount(src: string, table = 0): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) return tables[table]?.rows.length ?? 0
  const reg = regionOfMd(src, table)
  return reg ? mdDataRows(reg).length : 0
}

export function tableCellStart(src: string, row: number, col: number, table = 0): number | null {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const info = tables[table]
    const tr = info?.rows[row]
    const cell = tr?.cells.find((c) => c.col <= col && col < c.col + c.colspan)
    return cell ? contentStart(src, cell.contentStart, cell.contentEnd) : null
  }
  const reg = regionOfMd(src, table)
  if (!reg) return null
  const r = mdDataRows(reg)[row]
  const range = r?.cells[col]
  return r && range ? contentStart(src, range.start, range.end) : null
}

export function tableCellStartAtIndex(src: string, row: number, cell: number, table = 0): number | null {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const info = tables[table]
    const c = info?.rows[row]?.cells[cell]
    return c ? contentStart(src, c.contentStart, c.contentEnd) : null
  }
  return tableCellStart(src, row, cell, table)
}

/**
 * 空/纯空白 Markdown 单元格定位（row=表行序号，0=表头；cell=行内子格序号；table=区域序号）。
 * 加行后新空格的内容起点落在格尾（== Rust td data-src 的 r.e）；drawCaret 用它按该格 DOM 矩形画光标。
 */
export function tableEmptyCellAt(src: string, at: number, table?: number): { table: number; row: number; cell: number } | null {
  const regs = mdRegions(src)
  if (!regs.length) return null
  const ti = table !== undefined ? table : tableIndexAt(src, at)
  const ri = ti >= 0 && ti < regs.length ? ti : regs.length === 1 ? 0 : -1
  if (ri < 0) return null
  const rows = mdDataRows(regs[ri]!)
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c]!
      // 点击空格、Tab 进入及光标限位可能分别落到格首、格尾和中间空格。
      if (at < cell.start || at > cell.end) continue
      if (src.slice(cell.start, cell.end).trim() !== '') continue
      return { table: ri, row: r, cell: c }
    }
  }
  return null
}

export function tableCaretCell(src: string, at: number, table?: number): { row: number; cell: number } | null {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let best: { row: number; cell: number; span: number } | null = null
    for (const t of tables) {
      if (table !== undefined && t.index !== table) continue
      for (const r of t.rows) {
        for (const c of r.cells) {
          if (at >= c.contentStart && at <= c.contentEnd) {
            const span = c.contentEnd - c.contentStart
            if (!best || span < best.span) best = { row: r.index, cell: c.cellIndex, span }
          }
        }
      }
    }
    return best ? { row: best.row, cell: best.cell } : null
  }
  const regs = mdRegions(src)
  const reg = table !== undefined ? regs[table] : mdTargetRegion(src, at)
  if (!reg) return null
  const rows = mdDataRows(reg)
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!
    for (let c = 0; c < row.cells.length; c++) {
      const range = row.cells[c]!
      if (at >= range.start && at <= range.end) return { row: r, cell: c }
    }
  }
  return null
}

/** 光标所在数据单元格序号（HTML 按该表 DOM 子格累计；Markdown 不含分隔行/列宽注释）。不在格内 -1。 */
export function tableDataIndex(src: string, at: number, table?: number): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let idx = table
    if (idx === undefined) {
      for (let ti = tables.length - 1; ti >= 0; ti--) {
        const t = tables[ti]!
        if (t.rows.some((r) => r.cells.some((c) => at >= c.contentStart && at <= c.contentEnd))) {
          idx = ti
          break
        }
      }
    }
    if (idx === undefined) idx = tableIndexAt(src, at)
    const info = tables[idx >= 0 ? idx : 0]
    if (!info) return -1
    let n = 0
    for (const r of info.rows) {
      for (const c of r.cells) {
        if (at >= c.contentStart && at <= c.contentEnd) return n
        n++
      }
    }
    return -1
  }
  const regs = mdRegions(src)
  let reg: MdRegion | null = null
  if (table !== undefined) reg = regs[table] ?? null
  else if (regs.length === 1) reg = regs[0]!
  else if (regs.length > 1) {
    reg = regs.find((r) => mdDataRows(r).some((row) => row.cells.some((c) => at >= c.start && at <= c.end))) ?? regs[0]!
  }
  if (!reg) return -1
  const cells = mdDataRows(reg).flatMap((r) => r.cells)
  return cells.findIndex((c) => at >= c.start && at <= c.end)
}

/** 光标所在视觉列号（0-based）；Markdown ragged 行按本行格序号；HTML 按视觉列（含 colspan）。 */
export function tableColIndex(src: string, at: number, table?: number): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let idx = table
    if (idx === undefined) idx = tableIndexAt(src, at)
    const info = tables[idx >= 0 ? idx : 0]
    if (!info) return 0
    for (const r of info.rows) for (const c of r.cells) if (at >= c.contentStart && at <= c.contentEnd) return c.col
    return 0
  }
  const reg = table !== undefined ? regionOfMd(src, table) : mdTargetRegion(src, at)
  if (!reg) return 0
  for (const row of mdDataRows(reg)) {
    for (let c = 0; c < row.cells.length; c++) {
      const r = row.cells[c]!
      if (at >= r.start && at <= r.end) return c
    }
  }
  return 0
}

export function tableCellOffset(src: string, at: number, dir: 1 | -1, table = 0): number | 'add' | null {
  const reg = regionOfMd(src, table)
  if (!reg) return null
  const cells = mdDataRows(reg).flatMap((r) => r.cells)
  if (!cells.length) return null
  let i = cells.findIndex((c) => at >= c.start && at <= c.end)
  if (i < 0) i = dir > 0 ? -1 : cells.length
  const n = i + dir
  if (n >= 0 && n < cells.length) return cells[n]!.start
  if (dir > 0 && n >= cells.length) return 'add'
  return null
}

/**
 * Tab 导航目标：返回目标单元格的内容起点（跳过前导空白）。末格向右返回 'add'；首格向左返回 null。
 * 多/嵌套 HTML 表按光标所在表导航；`table` 可显式指定。Markdown 容器表同理。
 */
export function tableNav(src: string, at: number, dir: 1 | -1, table?: number): number | 'add' | null {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let ti = table !== undefined ? table : tableIndexAt(src, at)
    if (ti < 0 || ti >= tables.length) {
      if (tables.length === 1) ti = 0
      else ti = at > tables[tables.length - 1]!.closeEnd ? tables.length - 1 : 0
    }
    const info = tables[ti]!
    const cells = info.rows.flatMap((r) => r.cells)
    if (!cells.length) return null
    const pos = Math.max(0, Math.min(at, src.length))
    let i = cells.findIndex((c) => pos >= c.contentStart && pos <= c.contentEnd)
    if (i < 0) {
      if (dir > 0) {
        const next = cells.findIndex((c) => c.contentStart > pos)
        if (next < 0) return 'add'
        const c = cells[next]!
        return contentStart(src, c.contentStart, c.contentEnd)
      }
      let prev = -1
      for (let k = 0; k < cells.length; k++) if (cells[k]!.contentEnd <= pos) prev = k
      if (prev < 0) return null
      const c = cells[prev]!
      return contentStart(src, c.contentStart, c.contentEnd)
    }
    const n = i + dir
    if (n >= cells.length) return dir > 0 ? 'add' : null
    if (n < 0) return null
    const c = cells[n]!
    return contentStart(src, c.contentStart, c.contentEnd)
  }
  const regs = mdRegions(src)
  if (!regs.length) return null
  let ri = table !== undefined ? table : tableIndexAt(src, at)
  if (ri < 0 || ri >= regs.length) ri = regs.length === 1 ? 0 : at > regs[regs.length - 1]!.rows[regs[regs.length - 1]!.rows.length - 1]!.line.end ? regs.length - 1 : 0
  const reg = regs[ri]!
  const cells = mdDataRows(reg).flatMap((r) => r.cells)
  if (!cells.length) return null
  const pos = Math.max(0, Math.min(at, src.length))
  let i = cells.findIndex((c) => pos >= c.start && pos <= c.end)
  if (i < 0) {
    if (dir > 0) {
      const next = cells.findIndex((c) => c.start > pos)
      if (next < 0) return 'add'
      const c = cells[next]!
      return contentStart(src, c.start, c.end)
    }
    let prev = -1
    for (let k = 0; k < cells.length; k++) if (cells[k]!.end <= pos) prev = k
    if (prev < 0) return null
    const c = cells[prev]!
    return contentStart(src, c.start, c.end)
  }
  const n = i + dir
  if (n >= cells.length) return dir > 0 ? 'add' : null
  if (n < 0) return null
  const c = cells[n]!
  return contentStart(src, c.start, c.end)
}

// ---------------------------------------------------------------------------
// Markdown 行级改写（保留容器前缀 / 容器内注释 / 其它块内行）
// ---------------------------------------------------------------------------

function widthCommentEdit(
  lines: SrcLine[], after: SrcLine, tail: ColsTail | null, prefix: string, eol: string, widths: number[],
): Edit {
  const comment = `<!-- mo-cols: ${widths.join(',')} -->`
  if (!tail) return { start: after.end, end: after.end, text: eol + prefix + comment }
  const first = lines[tail.startLine]!
  const last = lines[tail.endLine]!
  return { start: first.start + first.prefix.length, end: last.start + last.raw.trimEnd().length, text: comment }
}

function finishMdColumns(src: string, reg: MdRegion, edits: Edit[], widths: number[]): string {
  const tail = tailCols(reg.lines, reg.lastIndex)
  if (widths.length || tail) {
    edits.push(widthCommentEdit(reg.lines, reg.lines[reg.lastIndex]!, tail, reg.contPrefix, reg.eol, widths))
  }
  return applyEdits(src, edits)
}

/** 独立 Markdown 表按原列号重排。空位是新列，分隔行和列宽使用同一份映射。 */
export function remapTableColumns(src: string, order: (number | null)[]): string {
  const reg = regionOfMd(src)
  if (!reg || reg.container || !tableOnlyMd(reg) || !order.length || isHtmlTable(src)) return src
  const size = reg.rows[0].cells.length
  const kept = order.filter((i): i is number => i !== null)
  if (kept.some(i => !Number.isInteger(i) || i < 0 || i >= size) || new Set(kept).size !== kept.length ||
      reg.rows.some(row => row.cells.length > size)) return src
  const widths = tailCols(reg.lines, reg.lastIndex)?.values ?? []
  if (widths.length > size) return src
  const edits = reg.rows.map(({ line, cells, sep }) => {
    const parts = order.map(i => {
      const cell = i === null ? undefined : cells[i]
      const part = cell ? src.slice(cell.start, cell.end) : sep ? ' --- ' : '  '
      return escapedAt(part, part.length) ? part + ' ' : part
    })
    // 空格移到首尾、只剩一列时也必须能解析；行尾的反斜杠不能转义新边框。
    const text = line.prefix + '|' + parts.join('|') + '|'
    return { start: line.start, end: line.end, text }
  })
  return finishMdColumns(src, reg, edits, widths.length ? order.map(i => i === null ? 0 : widths[i] ?? 0) : [])
}

/** 追加一行：Markdown 加在表体末尾（列宽注释/空行之前）；HTML 加在目标表的 `</tbody>`/`</table>` 前。 */
export function tableAddRow(src: string, table = 0): string {
  const tables = supportedHtmlTables(src)
  if (tables.length) return htmlAddRow(src, tables, table)
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const cols = Math.max(1, reg.rows[0]!.cells.length)
  // 无外竖线表的新空行若写成 `  |  `，comrak 会判成表外段落；带一次外竖线仍属同一张表（F-04）。
  const row = `|${'  | '.repeat(cols).replace(/ \| $/, ' |')}`.replace(/\| $/, '|')
  const out = reg.lines.map((l) => l.raw)
  out.splice(reg.lastIndex + 1, 0, reg.contPrefix + `|${'  |'.repeat(cols)}`)
  void row
  return out.join(reg.eol)
}

/** 删除光标所在数据行；表头行不删。 */
export function tableDeleteRow(src: string, at: number, table?: number): string {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let ti = table
    if (ti === undefined) {
      for (let k = tables.length - 1; k >= 0; k--) {
        if (tables[k]!.rows.some((r) => at >= r.start && at <= r.end)) {
          ti = k
          break
        }
      }
      if (ti === undefined) ti = tableIndexAt(src, at)
    }
    const info = tables[ti >= 0 ? ti : 0]
    if (!info) return src
    const row = info.rows.find((r) => at >= r.start && at <= r.end || r.cells.some((c) => at >= c.contentStart && at <= c.contentEnd))
    if (!row || row.index === 0) return src
    return removeHtmlRow(src, info, row)
  }
  const reg = table !== undefined ? regionOfMd(src, table) : mdTargetRegion(src, at)
  if (!reg) return src
  const rows = mdDataRows(reg)
  const ri = rows.findIndex((r) => at >= r.line.start && at <= r.line.end || r.cells.some((c) => at >= c.start && at <= c.end))
  if (ri <= 0) return src
  const out = reg.lines.map((l) => l.raw)
  out.splice(rows[ri]!.lineIndex, 1)
  return out.join(reg.eol)
}

/** 删除指定行序号（0 = 表头，不允许删）。HTML 目标表直接行序；Markdown 非分隔行序。 */
export function tableDeleteRowAt(src: string, rowIndex: number, table = 0): string {
  if (!(rowIndex > 0)) return src
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const info = tables[table]
    const row = info?.rows[rowIndex]
    if (!info || !row) return src
    return removeHtmlRow(src, info, row)
  }
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const rows = mdDataRows(reg)
  const target = rows[rowIndex]
  if (!target) return src
  const out = reg.lines.map((l) => l.raw)
  out.splice(target.lineIndex, 1)
  return out.join(reg.eol)
}

/** 删除 Markdown 的一列。合并后的 HTML 表、最后一列均不做改写。 */
export function tableDeleteColAt(src: string, col: number, table = 0): string {
  if (supportedHtmlTables(src).length || !Number.isInteger(col) || col < 0) return src
  const reg = regionOfMd(src, table)
  const width = reg?.rows[0]?.cells.length ?? 0
  if (!reg || width < 2 || col >= width) return src
  const edits: Edit[] = []
  for (const { line } of reg.rows) {
    const cells = rowCellRanges(line.content).map(r => line.content.slice(r.start, r.end))
    cells.splice(col, 1)
    while (cells.length < width - 1) cells.push('  ')
    // 保留首尾管道，避免只剩一列或边缘为空时被当作普通段落。
    edits.push({ start: line.start, end: line.end, text: line.prefix + '|' + cells.join('|') + '|' })
  }
  const widths = tableColWidths(src, table)
  widths.splice(col, 1)
  return finishMdColumns(src, reg, edits, widths)
}

/**
 * 在右侧插一列（col 为被点击/光标所在列的视觉列号，新列插在 col 之后）。
 * Markdown 保留每行容器前缀；HTML 按目标表的视觉列边界插 `<th>`/`<td>`。
 */
export function tableInsertColAt(src: string, col: number, table = 0): string {
  const tables = supportedHtmlTables(src)
  if (tables.length) return htmlInsertCol(src, tables, table, col)
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const width = Math.max(1, ...reg.rows.map((r) => r.cells.length))
  const req = Number.isFinite(col) ? Math.floor(col) : 0
  const target = Math.max(0, Math.min(width - 1, req))
  const edits: Edit[] = []
  for (const row of reg.rows) {
    const line = row.line
    const raw = rowCellRanges(line.content).map((r) => line.content.slice(r.start, r.end))
    const pad = row.sep ? ' --- ' : '  '
    while (raw.length < width) raw.push(pad)
    raw.splice(Math.min(target + 1, raw.length), 0, pad)
    const outer = outerPipes(line.content)
    const content = `${outer.left ? '|' : ''}${raw.join('|')}${outer.right || !raw[raw.length - 1].trim() ? '|' : ''}`
    edits.push({ start: line.start, end: line.end, text: line.prefix + content })
  }
  const widths = tableColWidths(src, table)
  if (widths.length) {
    widths.splice(Math.min(target + 1, widths.length), 0, 0)
  }
  return finishMdColumns(src, reg, edits, widths)
}

/** 在光标所在列的右侧加一列。整张表仍是一块。 */
export function tableInsertCol(src: string, at: number, table?: number): string {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    let ti = table
    if (ti === undefined) {
      for (let k = tables.length - 1; k >= 0; k--) {
        if (tables[k]!.rows.some((r) => r.cells.some((c) => at >= c.start && at <= c.end))) {
          ti = k
          break
        }
      }
      if (ti === undefined) ti = tableIndexAt(src, at)
    }
    const idx = ti >= 0 ? ti : 0
    const info = tables[idx]
    if (!info) return src
    let cell: HtmlCellInfo | undefined
    for (const r of info.rows) for (const c of r.cells) if (at >= c.start && at <= c.end) cell = c
    return tableInsertColAt(src, cell ? cell.col + cell.colspan - 1 : 0, idx)
  }
  const ti = table ?? tableTargetAt(src, at)
  return tableInsertColAt(src, tableColIndex(src, at, ti), ti)
}

/** 插列的视觉列目标（HTML 新列所在列号 0-based；Markdown 新列索引）。 */
export function tableInsertColTarget(src: string, col: number, table = 0): number {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const info = tables[table]
    return info ? htmlInsertBoundary(info, col) : 0
  }
  const reg = regionOfMd(src, table)
  if (!reg) return 0
  const width = Math.max(1, ...reg.rows.map((r) => r.cells.length))
  const req = Number.isFinite(col) ? Math.floor(col) : 0
  return Math.max(0, Math.min(width - 1, req)) + 1
}

/**
 * 对齐：Markdown 改分隔行的冒号；HTML 表不改（菜单里隐藏，安全 no-op）。
 */
export function tableAlign(src: string, align: 'left' | 'center' | 'right', table = 0): string {
  if (supportedHtmlTables(src).length) return src
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const out = reg.lines.map((l) => l.raw)
  for (const row of reg.rows) {
    if (!row.sep) continue
    const content = row.line.content.replace(/:?-+:?/g, (m) => {
      const n = Math.max(3, m.replace(/:/g, '').length)
      const dash = '-'.repeat(n)
      if (align === 'center') return `:${dash}:`
      if (align === 'right') return `${dash}:`
      return dash
    })
    out[row.lineIndex] = row.line.prefix + content
  }
  return out.join(reg.eol)
}

// ---------------------------------------------------------------------------
// 列宽（表尾注释 + HTML colgroup；多表按目标表 colgroup）
// ---------------------------------------------------------------------------

const STYLE_WIDTH = /(^|;)(\s*width\s*:\s*)([^;]*)/i

function colWidth(src: string, span: { start: number; end: number }): number {
  const tag = src.slice(span.start, span.end)
  const style = attribute(tag, 'style')?.value ?? ''
  const value = STYLE_WIDTH.exec(style)?.[3] ?? attribute(tag, 'width')?.value ?? ''
  return Number(/^\s*(\d+)(?:px)?\s*$/i.exec(value)?.[1] ?? 0)
}

/** 原地修改目标列，保留列组属性、旁列、缩进和注释。 */
function setColWidth(tag: string, width: number): string {
  const style = attribute(tag, 'style')
  const attr = style ?? attribute(tag, 'width')
  if (!attr) return tag.slice(0, 4) + ` style="width:${width}px"` + tag.slice(4)
  let value = String(width)
  if (style) {
    value = STYLE_WIDTH.test(style.value)
      ? style.value.replace(STYLE_WIDTH, (_, delim, key) => `${delim}${key}${width}px`)
      : `${style.value}${style.value.endsWith(';') ? '' : ';'}width:${width}px`
  }
  const start = attr.start + attr.raw.match(/^\s+[^=]+\s*=\s*["']?/)![0].length
  return tag.slice(0, start) + value + tag.slice(start + attr.value.length)
}

/** 仅在首次写入目标表的注释时提示。多张 HTML 表各用自己的 colgroup。 */
export function addsWidthComment(src: string, table: number): boolean {
  const tables = supportedHtmlTables(src)
  if (tables.length) return tables.length === 1 && table === 0 && !htmlTailCols(src, tables[0]!)
  const reg = regionOfMd(src, table)
  return !!reg && !tailCols(reg.lines, reg.lastIndex)
}

export function tableColWidths(src: string, table = 0): number[] {
  const tables = supportedHtmlTables(src)
  if (tables.length) {
    const info = tables[table]
    if (!info) return []
    if (tables.length === 1) {
      const tail = htmlTailCols(src, info)
      if (tail) return tail.values
    }
    return info.colgroup ? info.colgroup.cols.map((c) => colWidth(src, c)) : []
  }
  const reg = regionOfMd(src, table)
  if (!reg) return []
  const tail = tailCols(reg.lines, reg.lastIndex)
  return tail ? tail.values : []
}

/** 按可见内容分配比例或彻底移除独立表的列宽注释，不碰表头分隔行。 */
export function sizeTableColumns(src: string, table: number, available: number, equal = false): string {
  const reg = regionOfMd(src, table)
  if (!reg || !Number.isFinite(available) || available < 1) return src
  const data = mdDataRows(reg)
  const n = data[0]?.cells.length
  if (!n || data.some(row => row.cells.length !== n)) return src
  if (equal) {
    const tail = tailCols(reg.lines, reg.lastIndex)
    if (!tail) return src
    const first = reg.lines[tail.startLine], last = reg.lines[tail.endLine]
    const at = tail.startLine === reg.lastIndex + 1 ? reg.lines[reg.lastIndex].end : first.start
    const after = at === first.start ? reg.lines[tail.endLine + 1]?.start ?? last.end : last.end
    return src.slice(0, at) + src.slice(after)
  }
  const weights = Array<number>(n).fill(4)
  for (const row of data) row.cells.forEach((cell, i) => {
    let score = 0
    for (const c of src.slice(cell.start, cell.end).trim()) {
      score += c.charCodeAt(0) <= 127 ? 0.55 : 1
      if (score >= 28) break
    }
    weights[i] = Math.max(weights[i], score)
  })
  const total = weights.reduce((a, b) => a + b, 0)
  return finishMdColumns(src, reg, [], weights.map(w =>
    Math.max(48, Math.min(1200, Math.round(48 + Math.max(0, available - n * 48) * w / total)))))
}

export function tableSetColWidth(src: string, col: number, px: number, table = 0): string {
  if (!Number.isInteger(col) || col < 0 || !Number.isFinite(px)) return src
  const w = Math.max(48, Math.min(1200, Math.round(px)))
  const tables = supportedHtmlTables(src)
  if (tables.length) return htmlSetColWidth(src, tables, table, col, w)
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const cols = Math.max(...reg.rows.map(r => r.cells.length))
  const current = tailCols(reg.lines, reg.lastIndex)?.values ?? []
  if (col >= cols || current[col] === w) return src
  const widths = Array.from({ length: Math.max(cols, current.length) }, (_, i) => current[i] || 0)
  widths[col] = w
  return finishMdColumns(src, reg, [], widths)
}

// ---------------------------------------------------------------------------
// HTML 表写操作（多/嵌套目标表；容器前缀原样保留，新行/列内联插入）
// ---------------------------------------------------------------------------

type Edit = { start: number; end: number; text: string }

function applyEdits(src: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let end = src.length
  const parts: string[] = []
  for (const e of sorted) {
    parts.push(src.slice(e.end, end), e.text)
    end = e.start
  }
  parts.push(src.slice(0, end))
  return parts.reverse().join('')
}

/** 插列的视觉列目标：边界落在任意跨列单元格内部时，挪到这些跨列格之后的最大列尾（F-09）。 */
function htmlInsertBoundary(info: HtmlTableInfo, col: number): number {
  const req = Math.max(0, Number.isFinite(col) ? Math.floor(col) : 0)
  let boundary = Math.min(info.cols, req + 1)
  for (let again = true; again; ) {
    again = false
    for (const row of info.rows) {
      for (const c of row.cells) {
        if (c.col < boundary && boundary < c.col + c.colspan) {
          boundary = c.col + c.colspan
          again = true
        }
      }
    }
  }
  return Math.min(info.cols, boundary)
}

/**
 * 写 HTML 表列宽：更新目标表 `<colgroup>`；单表（含容器单表）沿用表尾 `<!-- mo-cols -->` 注释，
 * 多表只用各自 `<colgroup>`（不写会歧义的全局注释）。目标表不存在时安全 no-op。
 */
function writeHtmlColGroup(src: string, tables: HtmlTableInfo[], table: number, col: number, w: number): string {
  const info = tables[table]
  if (!info || col >= info.cols) return src
  const existing = tableColWidths(src, table)
  if (existing[col] === w) return src
  const group = info.colgroup
  const cols = Math.max(info.cols, existing.length, group?.cols.length ?? 0)
  const widths = Array.from({ length: cols }, (_, i) => existing[i] || 0)
  widths[col] = w
  const edits: Edit[] = []
  const target = group?.cols[col]
  if (target) edits.push({ ...target, text: setColWidth(src.slice(target.start, target.end), w) })
  const missing = widths.slice(group?.cols.length ?? 0).map(x => x ? `<col style="width:${x}px">` : '<col>').join('')
  if (missing) {
    const at = group ? group.cols.at(-1)?.end ?? group.openEnd : info.openEnd
    edits.push({ start: at, end: at, text: group ? missing : `<colgroup>${missing}</colgroup>` })
  }
  return finishHtmlEdits(src, tables, info, edits, widths)
}

function finishHtmlEdits(
  src: string,
  tables: HtmlTableInfo[],
  info: HtmlTableInfo,
  edits: Edit[],
  widths: number[] | null,
): string {
  // 多表不写全局注释；单表写/更新表尾（容器内带容器前缀）注释。
  if (tables.length !== 1 || !widths) return applyEdits(src, edits)
  const eol = eolOf(src)
  const lines = srcLines(src)
  const prefix = htmlCommentPrefix(src, info, lines)
  const tail = htmlTailCols(src, info, lines)
  const closePos = Math.max(info.closeStart, info.closeEnd - 1)
  const closeLine = lines.find((l) => l.start <= closePos && closePos <= l.end) ?? lines[lines.length - 1]!
  edits.push(widthCommentEdit(lines, closeLine, tail, prefix, eol, widths))
  return applyEdits(src, edits)
}

function htmlAddRow(src: string, tables: HtmlTableInfo[], table: number): string {
  const info = tables[table]
  if (!info) return src
  const cols = Math.max(1, info.cols)
  const row = `<tr>${'<td></td>'.repeat(cols)}</tr>`
  const at = info.lastTbodyClose != null ? info.lastTbodyClose : info.closeStart
  // 容器内插行不能加裸换行（会在 `>`/缩进前缀处断掉容器）：直接内联在闭合标签前；
  // 顶层 HTML 块沿用「前后加换行」的格式，避免与既有源码缩进粘连。
  if (info.container) return src.slice(0, at) + row + src.slice(at)
  const nl = eolOf(src)
  const before = src.slice(0, at)
  const after = src.slice(at)
  const sep = before.endsWith('\n') ? '' : nl
  return `${before}${sep}${row}${nl}${after}`
}

/** 只改目标表：删掉 `</tbody>` 前/`</table>` 前的对应行；容器/嵌套表坐标都来自目标表自己的直接行。 */
function htmlInsertCol(src: string, tables: HtmlTableInfo[], table: number, col: number): string {
  const info = tables[table]
  if (!info || !info.rows.length) return src
  const boundary = htmlInsertBoundary(info, col)
  const edits: Edit[] = []
  for (const row of info.rows) {
    let k = row.cells.findIndex((c) => c.col >= boundary)
    if (k < 0) k = row.cells.length
    const hasTh = row.cells.some((c) => c.tag === 'th') || (row.cells.length === 0 && row.index === 0 && info.rows.some((r) => r.cells.some((c) => c.tag === 'th')))
    const cellHtml = hasTh ? '<th></th>' : '<td></td>'
    const at = k < row.cells.length ? row.cells[k]!.start : row.cells.length ? row.cells[row.cells.length - 1]!.end : row.openEnd
    edits.push({ start: at, end: at, text: cellHtml })
  }
  const existingWidths = tableColWidths(src, table)
  if (info.colgroup) {
    const cols = info.colgroup.cols
    const atCol = Math.min(boundary, cols.length)
    const at = atCol < cols.length ? cols[atCol]!.start : info.colgroup.closeStart >= 0 ? info.colgroup.closeStart : cols.at(-1)?.end ?? info.colgroup.openEnd
    edits.push({ start: at, end: at, text: '<col>' })
  }
  let widths: number[] | null = null
  // 普通插列不引入墨的扩展注释；已有注释才需要随列移动。
  if (existingWidths.length && tables.length === 1 && htmlTailCols(src, info)) {
    widths = [...existingWidths]
    widths.splice(Math.min(boundary, widths.length), 0, 0)
  }
  return finishHtmlEdits(src, tables, info, edits, widths)
}

function htmlSetColWidth(src: string, tables: HtmlTableInfo[], table: number, col: number, w: number): string {
  return writeHtmlColGroup(src, tables, table, col, w)
}

function removeHtmlRow(src: string, info: HtmlTableInfo, row: HtmlRowInfo): string {
  const edits: Edit[] = []
  // 1) 上方跨过被删行的 rowspan 收缩（删“被覆盖的行”）。
  for (const r of info.rows) {
    if (r.index >= row.index) continue
    for (const c of r.cells) {
      if (c.rowspan <= 1 || c.row + c.rowspan <= row.index) continue
      const ns = c.rowspan - 1
      const tag = src.slice(c.start, c.openEnd)
      const nextTag =
        ns > 1
          ? tag.replace(/\browspan\s*=\s*["']?\d+["']?/i, `rowspan="${ns}"`)
          : tag.replace(/\s*\browspan\s*=\s*["']?\d+["']?/i, '')
      edits.push({ start: c.start, end: c.openEnd, text: nextTag })
    }
  }
  // 2) 被删行自己拥有 rowspan>1 的单元格：下方被覆盖行对应视觉列补空 <td>（F-07）。
  for (const c of row.cells) {
    if (c.rowspan <= 1) continue
    const lastCovered = Math.min(info.rows.length - 1, row.index + c.rowspan - 1)
    for (let rr = row.index + 1; rr <= lastCovered; rr++) {
      const tr = info.rows[rr]!
      const target = tr.cells.find((x) => x.col >= c.col)
      let at: number
      if (target) at = target.start
      else if (tr.cells.length) {
        const lastCell = tr.cells[tr.cells.length - 1]!
        at = lastCell.col + lastCell.colspan <= c.col ? lastCell.end : tr.openEnd
      } else at = tr.openEnd
      edits.push({ start: at, end: at, text: '<td></td>'.repeat(c.colspan) })
    }
  }
  // 3) 删除整行：独占一行时把容器前缀/缩进和行尾换行一起删掉（避免留下 `> ` 空行/幽灵块）。
  const lineStart = src.lastIndexOf('\n', Math.max(0, row.start - 1)) + 1
  const nl = src.indexOf('\n', row.end)
  const lineEnd = nl < 0 ? src.length : nl
  const before = src.slice(lineStart, row.start)
  const after = src.slice(row.end, lineEnd)
  if (/^[ \t>]*$/.test(before) && after.trim() === '') {
    let b = lineEnd
    if (src[b] === '\r') b++
    if (src[b] === '\n') b++
    edits.push({ start: lineStart, end: b, text: '' })
  } else {
    let a = row.start
    while (a > 0 && (src[a - 1] === ' ' || src[a - 1] === '\t')) a--
    let b = row.end
    if (src[b] === '\r') b++
    if (src[b] === '\n') b++
    edits.push({ start: a, end: b, text: '' })
  }
  return applyEdits(src, edits)
}

// --- 合并：单元格内联 Markdown → 安全 HTML -------------------------------------

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** 普通文本转义，但保留合法 HTML 实体（`&amp;` 不二次转义成字面）。 */
function escText(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (ch === '&') {
      const m = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/.exec(s.slice(i))
      if (m) {
        out += m[0]
        i += m[0].length - 1
        continue
      }
      out += '&amp;'
    } else if (ch === '<') out += '&lt;'
    else if (ch === '>') out += '&gt;'
    else if (ch === '"') out += '&quot;'
    else if (ch === "'") out += '&#39;'
    else out += ch
  }
  return out
}

function decodeEntitiesForCheck(s: string): string {
  return s
    .replace(/&#(x[0-9a-f]+|\d+);?/gi, (_, n: string) => {
      const code = n[0]?.toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : parseInt(n, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;/gi, ':')
    .replace(/&(?:tab|newline);/gi, '')
}

function safeUrl(url: string, image = false): string | null {
  const u = url.trim()
  if (!u) return null
  const probe = decodeEntitiesForCheck(u).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase()
  if (!probe) return null
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(probe)
  if (scheme) {
    if (image && /^data:image\/(?:png|jpe?g|gif|webp|bmp);/.test(probe)) return u
    if (!/^(?:https?|mailto|tel|ftp)$/.test(scheme[1]!)) return null
  }
  return u
}

function unescapeMd(s: string): string {
  return s.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
}

function attrValue(attrs: string, name: string): string | null {
  return attribute(attrs, name)?.value ?? null
}

const RAW_INLINE_TAGS = new Set(['br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'strike', 'code', 'mark', 'sub', 'sup', 'kbd', 'small', 'a', 'img'])
const RAW_TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)(\/?)>/

/** 只放行编辑器自己会写的安全行内标签/属性；其它原始 HTML 一律转义，防 XSS 与破表。 */
function sanitizeHtmlTag(raw: string): string | null {
  const m = RAW_TAG.exec(raw)
  if (!m) return null
  const closing = m[1] === '/'
  const tag = m[2]!.toLowerCase()
  const attrs = m[3] ?? ''
  if (!RAW_INLINE_TAGS.has(tag)) return null
  if (tag === 'br') return closing ? '' : '<br>'
  if (tag === 'a') {
    if (closing) return '</a>'
    const href = attrValue(attrs, 'href')
    const title = attrValue(attrs, 'title')
    const name = attrValue(attrs, 'name')
    const safe = href != null ? safeUrl(unescapeMd(href)) : null
    if (safe == null) {
      // 无 href 的锚点：保留安全的 name（comrak 的 `<a name="x">y</a>` 不再只剩悬空闭标签）。
      if (name != null && name.trim() !== '') return `<a name="${escText(name)}">`
      return ''
    }
    return `<a href="${escText(safe)}"${title != null ? ` title="${escText(title)}"` : ''}>`
  }
  if (tag === 'img') {
    if (closing) return ''
    const src = attrValue(attrs, 'src')
    const alt = attrValue(attrs, 'alt') ?? ''
    const safe = src != null ? safeUrl(unescapeMd(src), true) : null
    if (safe == null) return escText(alt)
    const w = attrValue(attrs, 'width')
    const wn = w && /^\d{1,4}$/.test(w.trim()) ? w.trim() : ''
    const title = attrValue(attrs, 'title')
    return `<img src="${escText(safe)}" alt="${escText(alt)}"${title == null ? '' : ` title="${escText(title)}"`}${wn ? ` width="${wn}"` : ''}>`
  }
  return `${closing ? '</' : '<'}${tag}>`
}

function readBracket(s: string, i: number): { text: string; end: number } | null {
  let depth = 0
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++
      continue
    }
    if (s[j] === '[') depth++
    else if (s[j] === ']') {
      depth--
      if (depth === 0) return { text: s.slice(i + 1, j), end: j + 1 }
    }
  }
  return null
}

function readLinkDest(s: string, i: number): { url: string; title: string; end: number } | null {
  let j = i + 1
  let title = ''
  while (j < s.length && /\s/.test(s[j]!)) j++
  let url = ''
  if (s[j] === '<') {
    j++
    while (j < s.length && s[j] !== '>') {
      if (s[j] === '\\' && j + 1 < s.length) {
        url += s[j]! + s[j + 1]!
        j += 2
        continue
      }
      url += s[j]
      j++
    }
    if (s[j] !== '>') return null
    j++
  } else {
    let depth = 0
    while (j < s.length) {
      const c = s[j]!
      if (c === '\\' && j + 1 < s.length) {
        url += c + s[j + 1]!
        j += 2
        continue
      }
      if (c === '(') {
        depth++
        url += c
        j++
        continue
      }
      if (c === ')') {
        if (depth === 0) break
        depth--
        url += c
        j++
        continue
      }
      if (/\s/.test(c)) break
      url += c
      j++
    }
  }
  while (j < s.length && /\s/.test(s[j]!)) j++
  if (s[j] === '"' || s[j] === "'" || s[j] === '(') {
    const close = s[j] === '(' ? ')' : s[j]
    j++
    while (j < s.length && s[j] !== close) {
      if (s[j] === '\\' && j + 1 < s.length) {
        const nxt = s[j + 1]!
        // 与 Markdown 转义一致：标点转义还原成字面（`\"` → `"`），其余保留反斜杠。
        title += /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(nxt) ? nxt : '\\' + nxt
        j += 2
        continue
      }
      title += s[j]
      j++
    }
    if (s[j] === close) j++
    while (j < s.length && /\s/.test(s[j]!)) j++
  }
  if (s[j] !== ')') return null
  return { url, title, end: j + 1 }
}

/** 图片 alt 的纯文本形态：与 comrak 对齐——去掉强调/删除线/代码/链接标记，还原 `\|` 等转义，实体保留。 */
function mdAltText(s: string): string {
  return mdInlineToHtml(s, true)
}

/** 轻量但覆盖编辑器常见写法的单元格内联 Markdown → HTML（合并后仍是渲染结果，不是字面源码）；`plain` 输出纯文本。 */
function mdInlineToHtml(s: string, plain = false): string {
  const len = s.length
  let out = ''
  let i = 0
  let anchors = 0
  while (i < len) {
    const ch = s[i]!
    // 反斜杠转义：\| \* \[ \` 等 → 字面
    if (ch === '\\' && i + 1 < len && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(s[i + 1]!)) {
      out += escText(s[i + 1]!)
      i += 2
      continue
    }
    // 行内代码：内部全部字面
    if (ch === '`') {
      let n = 1
      while (s[i + n] === '`') n++
      let j = i + n
      let found = -1
      while (j < len) {
        if (s[j] === '`') {
          let k = j
          while (s[k] === '`') k++
          if (k - j === n) {
            found = j
            break
          }
          j = k
        } else j++
      }
      if (found >= 0) {
        let code = s.slice(i + n, found).replace(/\n/g, ' ')
        // GFM 表格里代码跨度内的字面竖线也必须写成 \|（否则先被分格）；渲染时还原为 |。
        code = code.replace(/\\\|/g, '|')
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) code = code.slice(1, -1)
        out += plain ? escHtml(code) : `<code>${escHtml(code)}</code>`
        i = found + n
        continue
      }
      out += escText('`'.repeat(n))
      i += n
      continue
    }
    // 图片 ![alt](url){width=240}
    if (ch === '!' && s[i + 1] === '[') {
      const br = readBracket(s, i + 1)
      if (br && br.end < len && s[br.end] === '(') {
        const dest = readLinkDest(s, br.end)
        if (dest) {
          let end = dest.end
          let width = ''
          const wm = /^\{width=(\d+)\}/.exec(s.slice(end))
          if (wm) {
            width = wm[1]!
            end += wm[0].length
          }
          const url = safeUrl(unescapeMd(dest.url), true)
          if (plain) out += mdAltText(br.text)
          else if (url) {
            const title = dest.title ? ` title="${escText(dest.title)}"` : ''
            out += `<img src="${escText(url)}" alt="${mdAltText(br.text)}"${title}${width ? ` width="${width}"` : ''}>`
          }
          else out += mdAltText(br.text)
          i = end
          continue
        }
      }
      out += '!'
      i++
      continue
    }
    // 链接 / 双链文本：[[...]] 留给 enhanceWikilinks 在 DOM 上收成可点双链
    if (ch === '[') {
      if (s[i + 1] === '[') {
        const end = s.indexOf(']]', i + 2)
        if (end > i + 2) {
          // GFM 表格里双链别名写作 `[[Note\|alias]]`；渲染时还原 `\|`，否则 enhanceWikilinks 目标变 `Note\`。
          out += escText(unescapeMd(s.slice(i, end + 2)))
          i = end + 2
          continue
        }
      }
      const br = readBracket(s, i)
      if (br && br.end < len && s[br.end] === '(') {
        const dest = readLinkDest(s, br.end)
        if (dest) {
          const url = safeUrl(unescapeMd(dest.url))
          if (plain) out += mdInlineToHtml(br.text, true)
          else if (url) {
            const title = dest.title ? ` title="${escText(unescapeMd(dest.title))}"` : ''
            out += `<a href="${escText(url)}"${title}>`
            anchors++
            out += mdInlineToHtml(br.text)
            anchors--
            out += '</a>'
          } else out += mdInlineToHtml(br.text)
          i = dest.end
          continue
        }
      }
      out += '['
      i++
      continue
    }
    // 原始行内 HTML：只放行白名单，<br>/<mark> 等保留；其它转义
    if (ch === '<') {
      const m = RAW_TAG.exec(s.slice(i))
      if (m) {
        if (plain) {
          out += escText(m[0])
          i += m[0].length
          continue
        }
        const clean = sanitizeHtmlTag(m[0])
        if (clean != null) {
          if (clean === '</a>') {
            // 只关掉真实输出过的开标签：不安全的 `<a href=javascript:>` 不能留悬空 `</a>`。
            if (anchors > 0) {
              out += clean
              anchors--
            }
          } else {
            if (clean.startsWith('<a ')) anchors++
            out += clean
          }
          i += m[0].length
          continue
        }
      }
      out += '&lt;'
      i++
      continue
    }
    // 强调 / 删除线 / 高亮
    if (ch === '*' || ch === '_' || ch === '~' || ch === '=') {
      let run = 1
      while (s[i + run] === ch) run++
      const emLike = ch === '*' || ch === '_'
      const strike = ch === '~'
      // comrak：单个或两个 `~` 是删除线；3+ 个波浪线整体当字面（`~~~x~~~` 不是 del）。
      if (strike && run > 2) {
        out += escText(ch.repeat(run))
        i += run
        continue
      }
      const valid = emLike || (strike ? run <= 2 : run === 2)
      const mrun = emLike ? run : strike ? run : 2
      const openerOk =
        valid &&
        i + mrun < len &&
        !/\s/.test(s[i + mrun]!) &&
        (ch !== '_' || i === 0 || !/[A-Za-z0-9]/.test(s[i - 1]!))
      if (openerOk) {
        let j = i + mrun
        let close = -1
        while (j < len) {
          if (s[j] === '\\') {
            j += 2
            continue
          }
          if (s[j] === '`') {
            let n = 1
            while (s[j + n] === '`') n++
            let k = j + n
            while (k < len) {
              if (s[k] === '`') {
                let q = k
                while (s[q] === '`') q++
                if (q - k === n) {
                  k = q
                  break
                }
                k = q
              } else k++
            }
            j = k
            continue
          }
          if (s[j] === ch) {
            let k = j
            while (s[k] === ch) k++
            const clen = k - j
            const closes =
              j > i + mrun &&
              !/\s/.test(s[j - 1]!) &&
              (ch !== '_' || k >= len || !/[A-Za-z0-9]/.test(s[k]!)) &&
              (emLike ? (mrun === 1 ? clen === 1 : clen >= mrun) : strike ? clen === mrun : clen >= mrun)
            if (closes) {
              close = j
              break
            }
            j = k
            continue
          }
          j++
        }
        if (close > i + mrun) {
          const inner = mdInlineToHtml(s.slice(i + mrun, close), plain)
          if (plain) out += inner
          else if (ch === '~') out += `<del>${inner}</del>`
          else if (ch === '=') out += `<mark>${inner}</mark>`
          else if (mrun >= 3) out += `<strong><em>${inner}</em></strong>`
          else if (mrun === 2) out += `<strong>${inner}</strong>`
          else out += `<em>${inner}</em>`
          i = close + mrun
          continue
        }
      }
      out += escText(ch)
      i++
      continue
    }
    // HTML 实体保持；裸 & 转义
    if (ch === '&') {
      const m = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/.exec(s.slice(i))
      if (m) {
        out += m[0]
        i += m[0].length
        continue
      }
      out += '&amp;'
      i++
      continue
    }
    out += escText(ch)
    i++
  }
  return out
}

/** 缩放时保留路径、图注和可选标题。 */
export function withImageWidth(src: string, url: string, width: number): string {
  if (!Number.isFinite(width)) return src
  const w = Math.max(32, Math.min(1600, Math.round(width)))
  return mapImages(src, (token, info) => {
    if ((url && url !== info.url) || info.width === w) return token
    if (info.alt == null) return setImageAttr(token, 'width', String(w))
    const title = info.title == null ? '' : ` title="${escapeImageAttr(info.title)}"`
    return `<img src="${escapeImageAttr(info.url)}" alt="${escapeImageAttr(info.alt)}"${title} width="${w}">`
  })
}

export function imageWidths(src: string): { url: string; width: number }[] {
  const out: { url: string; width: number }[] = []
  mapImages(src, (token, { url, width }) => {
    if (url && width && Number.isFinite(width)) out.push({ url, width })
    return token
  })
  return out
}

/** 光标所在数据单元格的序号（不含分隔行/列宽注释）。不在单元格里返回 -1。 */


/**
 * 把矩形区域并成一个单元格，整表改成 HTML。Markdown 表按容器前缀拆开后重建；
 * 容器内（引用/列表）每一行 HTML 仍带容器前缀（首行保留列表 marker），整块仍是 1 个 Quote/List。
 * 单元格 Markdown 内联转成安全 HTML；表头行保留 `<th>`；分隔行的对齐保留到单元格 `style`；
 * colspan/rowspan 保留；被 rowspan 完全覆盖的行不输出空 `<tr>`；列宽保留为 `<colgroup>` + 注释。
 * HTML 表（含多/嵌套表）不改写（安全 no-op）。
 */
export function tableMerge(src: string, r0: number, c0: number, r1: number, c1: number, table = 0): string {
  if (![r0, c0, r1, c1].every(Number.isInteger)) return src
  if (supportedHtmlTables(src).length) return src
  const reg = regionOfMd(src, table)
  if (!reg) return src
  const dataRows = mdDataRows(reg)
  const rows: string[][] = dataRows.map((row) => row.cells.map((c) => src.slice(c.start, c.end).trim()))
  const sepRow = reg.rows.find((r) => r.sep)
  const sepCells: string[] = sepRow ? rowCellRanges(sepRow.line.content).map((r) => sepRow.line.content.slice(r.start, r.end).trim()) : []
  const header = rows[0]
  if (!header || !rows.length) return src
  const cols = Math.max(1, header.length, sepCells.length, ...rows.map((r) => r.length))
  const top = Math.min(r0, r1)
  const bottom = Math.max(r0, r1)
  const left = Math.min(c0, c1)
  const right = Math.max(c0, c1)
  if (top < 0 || left < 0 || bottom >= rows.length || right >= cols) return src
  // 每格独立解析，避免 Markdown 标记跨格配对。重复内容也是真实原文。
  const merged = rows.slice(top, bottom + 1)
    .flatMap(row => row.slice(left, right + 1))
    .filter(Boolean)
    .map(cell => mdInlineToHtml(cell))
    .join('<br>')
  const align = sepCells.map((t) => {
    const x = t.trim()
    if (/^:.*:$/.test(x)) return 'center'
    if (/^:/.test(x)) return 'left'
    if (/:$/.test(x)) return 'right'
    return ''
  })
  const widths = tableColWidths(src, table)
  const alignAttr = (c: number) => (align[c] ? ` style="text-align:${align[c]}"` : '')
  const rowHtml = (r: number, tag: 'th' | 'td'): string => {
    let out = ''
    for (let c = 0; c < cols; c++) {
      const inside = r >= top && r <= bottom && c >= left && c <= right
      if (inside && !(r === top && c === left)) continue
      let attrs = ''
      if (r === top && c === left) {
        const cs = right - left + 1
        // 整行宽合并时被 rowspan 完全覆盖的行不输出；rowspan 收窄为实际保留的行数，
        // 否则残留的 rowspan 会在之后“下方加一行”时吞掉新行。
        const rs = left === 0 && right === cols - 1 ? 1 : bottom - top + 1
        if (cs > 1) attrs += ` colspan="${cs}"`
        if (rs > 1) attrs += ` rowspan="${rs}"`
      }
      attrs += alignAttr(c)
      const body = inside ? merged : mdInlineToHtml(rows[r]?.[c] ?? '')
      out += `<${tag}${attrs}>${body}</${tag}>`
    }
    return out
  }
  const htmlLines: string[] = []
  htmlLines.push('<table>')
  if (widths.length) {
    const total = Math.max(cols, widths.length)
    const colsHtml = Array.from({ length: total }, (_, i) => {
      const w = widths[i] || 0
      return w ? `<col style="width:${w}px">` : '<col>'
    }).join('')
    htmlLines.push(`<colgroup>${colsHtml}</colgroup>`)
  }
  // 跨 thead→tbody 的 rowspan 在浏览器里不会跨行组生效（实测 Chrome）：单个 <tbody> 才真正跨行。
  const fullWidth = left === 0 && right === cols - 1
  const crossHeaderRowspan = top === 0 && bottom >= 1 && !fullWidth
  if (crossHeaderRowspan) {
    htmlLines.push('<tbody>')
    htmlLines.push(`<tr>${rowHtml(0, 'th')}</tr>`)
    for (let r = 1; r < rows.length; r++) {
      const cells = rowHtml(r, 'td')
      if (cells) htmlLines.push(`<tr>${cells}</tr>`)
    }
    htmlLines.push('</tbody>')
  } else {
    htmlLines.push('<thead>')
    htmlLines.push(`<tr>${rowHtml(0, 'th')}</tr>`)
    htmlLines.push('</thead>')
    let body = ''
    for (let r = 1; r < rows.length; r++) {
      const cells = rowHtml(r, 'td')
      // 整行都被 rowspan 覆盖时不输出空 <tr></tr>
      if (cells) body += `<tr>${cells}</tr>\n`
    }
    if (body) htmlLines.push('<tbody>', ...body.slice(0, -1).split('\n'), '</tbody>')
  }
  htmlLines.push('</table>')
  // 容器内每行都带前缀：首行沿用原前缀（列表 marker 保留），续行用等宽缩进/引用前缀。
  const rendered = htmlLines.map((l, i) => (i === 0 ? reg.firstPrefix : reg.contPrefix) + l)
  // 仅替换表格行；原有列宽注释、后文及末尾换行均不属于改写范围。
  return src.slice(0, reg.lines[reg.headerIndex]!.start) + rendered.join(reg.eol) + src.slice(reg.lines[reg.lastIndex]!.end)
}

export function reorderLines(src: string, from: number, to: number): string | null {
  const lines = src.split('\n')
  if (from < 0 || to < 0 || from >= lines.length || to >= lines.length || from === to) return null
  const [line] = lines.splice(from, 1)
  lines.splice(to, 0, line)
  return lines.join('\n')
}

/**
 * 缩进当前行：列表、引用、普通段落和代码行。
 * 围栏标记行不动。已经顶格再减少时返回 null，调用方不要吃掉这个键。
 */
export function indentList(src: string, at: number, outdent: boolean): string | null {
  if (at < 0 || at > src.length) return null
  const lineStart = src.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  const nl = src.indexOf('\n', lineStart)
  const lineEnd = nl < 0 ? src.length : nl
  const line = src.slice(lineStart, lineEnd)
  const apply = (next: string): string | null =>
    next === line ? null : src.slice(0, lineStart) + next + src.slice(lineEnd)
  if (/^\s*```/.test(line)) return null
  if (/^(\s*)([-*+]|\d+[.)])\s+/.test(line) || /^\s*>/.test(line) || line.length >= 0) {
    if (/^\s*>/.test(line)) {
      if (outdent) return apply(line.replace(/^(\s*)>\s?/, '$1'))
      return apply(line.replace(/^(\s*)/, '$1> '))
    }
    if (outdent) {
      const cut = line.startsWith('\t') ? 1 : line.startsWith('  ') ? 2 : line.startsWith(' ') ? 1 : 0
      if (cut === 0) return null
      return apply(line.slice(cut))
    }
    return apply(`  ${line}`)
  }
  return null
}

export function withImageAlt(src: string, url: string, alt: string): string {
  const caption = alt.replace(/[\r\n]+/g, ' ')
  const ref = !url && referenceImage(src)
  if (ref) {
    const safe = caption.replace(/[\\[\]|]/g, c => '\\' + c)
    return '![' + safe + '][' + (ref[2] || ref[1]) + ']' + (ref[3] ?? '')
  }
  return mapImages(src, (token, info) => {
    if (url && info.url !== url) return token
    if (info.alt == null) return setImageAttr(token, 'alt', caption)
    const safe = caption.replace(/[\\[\]|]/g, c => '\\' + c)
    return `![${safe}` + token.slice(token.lastIndexOf('](', info.pathStart))
  })
}

/** 把标签写进文首 YAML。已有文首就替换 tags，没有就加在最前。 */
export function tagsToFrontMatter(text: string, tags: string[]): string {
  const open = /^---(\r?\n)/.exec(text)
  const quote = (t: string) => JSON.stringify(t)
  const tagLines = tags.length ? ['tags:', ...tags.map((t) => `  - ${quote(t)}`)] : ['tags: []']
  if (open) {
    const nl = open[1]
    let pos = open[0].length
    let fmEnd = -1
    let closeEnd = -1
    let delimiter = ''
    while (pos <= text.length) {
      const lineEnd = text.indexOf('\n', pos)
      const rawEnd = lineEnd < 0 ? text.length : lineEnd
      const line = text.slice(pos, rawEnd).replace(/\r$/, '')
      if ((line === '---' || line === '...') && pos > open[0].length) {
        fmEnd = pos
        closeEnd = lineEnd < 0 ? text.length : lineEnd + 1
        delimiter = line
        break
      }
      if (lineEnd < 0) break
      pos = lineEnd + 1
    }
    if (fmEnd > 0) {
      const fm = text.slice(open[0].length, fmEnd).replace(/\r\n/g, '\n')
      const fmLines = fm.replace(/\n+$/, '').split('\n')
      // 只有像 YAML 键值（首行有 key:）才当作 front matter；否则 `---` 是水平线/正文分隔。
      const first = fmLines.find((l) => l.trim() && !l.trim().startsWith('#'))
      if (first && /^[^\s:#][^:]*:\s*/.test(first)) {
        const i = fmLines.findIndex((l) => /^tags\s*:/.test(l))
        let mergedLines: string[]
        if (i >= 0) {
          let j = i + 1
          while (j < fmLines.length && (/^\s/.test(fmLines[j]!) || /^-/.test(fmLines[j]!))) j++
          mergedLines = [...fmLines.slice(0, i), ...tagLines, ...fmLines.slice(j)]
        } else {
          mergedLines = [...tagLines, ...fmLines]
        }
        const body = text.slice(closeEnd)
        return `---${nl}${mergedLines.join(nl)}${nl}${delimiter}${nl}${body}`
      }
    }
  }
  // 新建/保留 front matter：标签用 YAML 双引号，文档自身 EOL 沿用。
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const block = `${tagLines.join(nl)}${nl}`
  return `---${nl}${block}---${nl}${nl}${text}`
}
