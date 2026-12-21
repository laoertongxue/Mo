// 编辑动作的纯文本部分。所有偏移和 Rust edit 接口一致，使用 UTF-16。
export const diagrams = [
  ['flow', '流程图', 'flowchart LR\n  A[收到需求] --> B{评审通过？}\n  B -->|通过| C[实施]\n  B -->|调整| A'],
  [
    'sequence',
    '时序图',
    'sequenceDiagram\n  作者->>编辑器: 保存文档\n  编辑器->>磁盘: 写入\n  磁盘-->>作者: 保存成功',
  ],
  [
    'state',
    '状态图',
    'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Review\n  Review --> Published\n  Published --> [*]',
  ],
  [
    'class',
    '类图',
    'classDiagram\n  Notebook "1" *-- "*" Note\n  class Note {\n    +String title\n    +save()\n  }',
  ],
  ['er', '实体关系图', 'erDiagram\n  AUTHOR ||--o{ ARTICLE : writes\n  ARTICLE ||--o{ REVISION : has'],
  [
    'gantt',
    '甘特图',
    'gantt\n  title 写作计划\n  dateFormat YYYY-MM-DD\n  section 初稿\n  调研 :a, 2026-01-05, 3d\n  撰写 :after a, 5d',
  ],
  ['mindmap', '思维导图', 'mindmap\n  root((文章))\n    背景\n    观点\n      论据\n      例子\n    结论'],
  [
    'git',
    'Git 分支图',
    'gitGraph\n  commit\n  branch feature\n  checkout feature\n  commit\n  checkout main\n  merge feature',
  ],
  ['pie', '饼图', 'pie title 写作时间\n  "调研" : 30\n  "撰写" : 50\n  "校对" : 20'],
].map(([id, label, code]) => ({
  cmd: `mermaid-${id}` as const,
  label: `${label} · Mermaid`,
  text: '```mermaid\n' + code + '\n```',
}))

export function linkSelection(label: string, clipboard: string): string | null {
  const href = clipboard.trim()
  if (
    !label.trim() ||
    label === '\u200b' ||
    /[\r\n\[\]`]/.test(label) ||
    !/^https?:\/\//i.test(href) ||
    /[\s<>\\\x00-\x1f]/.test(href)
  )
    return null
  try {
    new URL(href)
  } catch {
    return null
  }
  const target = href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\|/g, '%7C')
  return label.replace(
    /^(\s*)(.+?)(\s*)$/,
    (_, left, text, right) => left + '[' + text.replaceAll('\\', '\\\\') + '](' + target + ')' + right,
  )
}

const pairs: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '（': '）',
  '【': '】',
  '《': '》',
  '“': '”',
  '「': '」',
  '"': '"',
  "'": "'",
}
export function surround(key: string, selection: string): string | null {
  return Object.hasOwn(pairs, key) && selection && !/[\r\n]/.test(selection)
    ? key + selection + pairs[key]
    : null
}

// 仅用于可见正文块。疑似代码、链接、公式、HTML、表格和引用定义的整行保持原样。
export function tidyProse(text: string): string {
  return text.replace(/[^\r\n]+/g, (line) => {
    if (!/\p{Script=Han}/u.test(line) || /[`$<>\[\]\\|@]|:\/\/|www\.|^\s{4}|^\s*(?:~~~|---|:::)/i.test(line))
      return line
    return line
      .replace(/(\p{Script=Han})([a-zA-Z0-9])/gu, '$1 $2')
      .replace(/([a-zA-Z0-9])(\p{Script=Han})/gu, '$1 $2')
      .replace(
        /(\p{Script=Han}) *([,!?;:]) *(?=\p{Script=Han}|$)/gu,
        (_, word, mark) => word + '，！？；：'[',!?;:'.indexOf(mark)],
      )
      .replace(
        /([a-zA-Z0-9]) *([,!?;:]) *(?=\p{Script=Han})/gu,
        (_, word, mark) => word + '，！？；：'[',!?;:'.indexOf(mark)],
      )
      .replace(/(\p{Script=Han}) +([，。！？、；：])/gu, '$1$2')
      .replace(/([，。！？、；：]) +(?=\p{Script=Han})/gu, '$1')
  })
}

export type TextChange = { start: number; end: number; text: string }

/** 把不重叠的块内修改合成单个事务。块间原始换行、空白和未选中的标记原样保留。 */
export function combineChanges(raw: string, changes: TextChange[]): TextChange | null {
  if (!changes.length) return null
  const start = changes[0].start
  let end = start
  const parts: string[] = []
  for (const change of changes) {
    if (change.start < end || change.end < change.start || change.start < 0 || change.end > raw.length)
      return null
    parts.push(raw.slice(end, change.start), change.text)
    end = change.end
  }
  const text = parts.join('')
  return text === raw.slice(start, end) ? null : { start, end, text }
}

export function splitRatio(n: number): number {
  return Number.isFinite(n) ? Math.min(72, Math.max(28, Math.round(n))) : 50
}

/** 空行仅在后续行也相同时作为锚点。有限向前查找，避免长文分配二维矩阵。 */
export function historyRows(before: string, after: string) {
  const left = before.split(/\r?\n/)
  const right = after.split(/\r?\n/)
  const rows: { old?: number; now?: number; same: boolean }[] = []
  let i = 0,
    j = 0,
    added = 0,
    removed = 0
  const anchor = (a: number, b: number) =>
    a < left.length && b < right.length && left[a] === right[b] &&
    (left[a].trim() !== '' || left[a + 1] === right[b + 1])
  while (i < left.length || j < right.length) {
    if (left[i] === right[j]) {
      rows.push({ old: i++, now: j++, same: true })
      continue
    }
    let a = i,
      b = j
    for (let distance = 1; distance <= 80; distance++) {
      if (anchor(i + distance, j)) {
        a += distance
        break
      }
      if (anchor(i, j + distance)) {
        b += distance
        break
      }
    }
    if (a === i && b === j) {
      a++
      b++
    }
    while ((i < a && i < left.length) || (j < b && j < right.length)) {
      const old = i < a && i < left.length ? i++ : undefined
      const now = j < b && j < right.length ? j++ : undefined
      if (old !== undefined) removed++
      if (now !== undefined) added++
      rows.push({ old, now, same: false })
    }
  }
  return { left, right, rows, added, removed }
}
