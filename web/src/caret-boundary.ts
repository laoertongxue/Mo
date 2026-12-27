const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** UTF-16 内部落点归到字素起点。普通中文和 ASCII 边界无需分段。 */
export function caretBoundary(text: string, offset: number): number {
  return graphemeEdge(text, offset, false)
}

/** 选区右端、编辑后插入点若落在新组合的字素内，取该字素的末尾。 */
export function afterGrapheme(text: string, offset: number): number {
  return graphemeEdge(text, offset, true)
}

function graphemeEdge(text: string, offset: number, right: boolean): number {
  if (offset <= 0 || offset >= text.length) return offset
  const ch = text.charCodeAt(offset)
  if ((ch >= 32 && ch <= 126) || (ch >= 0x4e00 && ch <= 0x9fff)) {
    const prev = text.charCodeAt(offset - 1)
    if ((prev >= 32 && prev <= 126) || (prev >= 0x4e00 && prev <= 0x9fff)) return offset
  }
  const part = graphemes.segment(text).containing(segmentProbe(text, offset))
  if (!part || part.index === offset) return offset
  return right ? part.index + part.segment.length : part.index
}

// 部分 WKWebView 在高代理项处的 containing(i) 返回前一个字素。
// 用同一码点的低代理项查询，在标准实现和 WebKit 上都命中目标字符。
export function segmentProbe(text: string, i: number): number {
  const code = text.charCodeAt(i)
  if (code < 0xd800 || code > 0xdbff) return i
  const next = text.charCodeAt(i + 1)
  return next >= 0xdc00 && next <= 0xdfff ? i + 1 : i
}
