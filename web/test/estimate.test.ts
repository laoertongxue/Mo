// P1-11 / UX-07 回归：估算器跟随真实行距/段距，标题按字号缩放，引用仅保留段间距；H4/首块 H1 对账。
import assert from 'node:assert/strict'
import { DEFAULT_METRICS, KIND, estimateHeight, type BlockMeta } from '../src/virtual.ts'

const b = (kind: number, lines = 1, chars = 20, extra: Partial<BlockMeta> = {}): BlockMeta => ({
  kind,
  lines,
  chars,
  u16_start: 0,
  start_line: 1,
  ...extra,
})
const near = (a: number, e: number, msg?: string) =>
  assert.ok(Math.abs(a - e) < 0.01, `${msg ?? ''} got ${a}, expect ${e}`)

const m = { lineH: 39.6, gap: 32, codeLineH: 13.5 * 1.72, colW: 680 }

// 日常：一行 51 个全角字，短段起点间距 26 + 8；旧文稿仍按自己的版心估高。
assert.deepEqual(DEFAULT_METRICS, { fontSize: 16, lineH: 26, gap: 8, colW: 820, codeLineH: 13.5 * 1.72 })
near(estimateHeight(b(KIND.PARAGRAPH, 1, 51), 820 / 16), 34)
near(estimateHeight(b(KIND.PARAGRAPH, 1, 52), 820 / 16), 60)
near(estimateHeight(b(KIND.H2, 1, 30), 820 / 16), 24 * 1.4 + 24 + 10)

// H4 = 正文行高 + 上下 margin（17 + 7），不是旧版 round(LINE_H) + GAP
near(estimateHeight(b(KIND.H4), 50, m), 39.6 + 24, 'H4 uses runtime lineH')
near(estimateHeight(b(KIND.H4), 50, { lineH: 29.7, gap: 18, codeLineH: 23.22 }), 53.7)

// 标题按字号缩放，单独调整行高不影响大标题
near(estimateHeight(b(KIND.H2), 50, m), 24 * 1.4 + 24 + 10)
near(estimateHeight(b(KIND.H3), 50, m), 19 * 1.45 + 16 + 8)
near(estimateHeight(b(KIND.CODE, 20, 20), 50, m), 20 * m.codeLineH + 30 + 22)
// 引用：blockquote padding 4+4 + margin 22，末段无段距
near(estimateHeight(b(KIND.QUOTE, 2, 20), 50, m), 1 * 39.6 + 8 + 22)
// 表格：固定 14.5px/1.7，行 padding 7+7 + 底边 1px，单元格按列宽折行
near(estimateHeight(b(KIND.TABLE, 4, 20), 50, m), 3 * (14.5 * 1.7 + 14 + 1) + 22)
// 警告框：固定 14.5px，padding 22 + margin 22 + 标题行 + 正文行（`.markdown-alert p` 覆盖标题样式，两行都 14.5×1.7）
near(estimateHeight(b(KIND.ALERT, 2, 20), 50, m), 2 * 14.5 * 1.7 + 22 + 22)

// 正文类：行距/段距改后必须跟着变，而非写死 28.8/18
near(estimateHeight(b(KIND.PARAGRAPH, 3, 120), 45, m), 3 * 39.6 + 32)
// 列表：每项 margin 2px 0（顶部 2 + 项间 2 → 2*items）叠加在行高和列表底部段距上
near(estimateHeight(b(KIND.LIST, 4, 20), 50, m), 4 * 39.6 + 4 * 2 + 32)

// 首块 H1 为 34px，后续 H1 为 30px。
near(estimateHeight(b(KIND.H1, 1, 4), 50, m, true), 34 * 1.3 + 4 + 20)
near(estimateHeight(b(KIND.H1), 50, m, false), 30 * 1.32 + 22 + 14)
// 27 个全角字折为两行。
near(estimateHeight(b(KIND.H1, 1, 27, { est_chars: 27 }), 45.09, m, true), 2 * 34 * 1.3 + 4 + 20)
// 680px 版心的 24px 二级标题最多容纳 28 个全角字。
near(estimateHeight(b(KIND.H2, 1, 30, { est_chars: 30 }), 45.09, m), 2 * 24 * 1.4 + 24 + 10)

console.log('estimate ok')
