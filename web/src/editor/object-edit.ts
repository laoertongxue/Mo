import { editImage, imageKey, mapImages } from './image-tools.ts'
import { imageNote } from './image-layout.ts'
import { htmlTableInfos } from '../markup-edit.ts'

export type ObjectAction = 'before' | 'after' | 'duplicate' | 'delete'
export type ObjectTarget =
  | { kind: 'image'; url: string; occurrence: number; range: { s: number; e: number } | null; htmlCount?: number }
  | { kind: 'table'; html: boolean }
  | { kind: 'diagram' }

type Change = { start: number; end: number; text: string; placeholder?: boolean }

// 同段多图只改命中的图片。不要把路径相同的第一张、图注、宽度后缀或相邻正文一起删掉。
function imageBounds(src: string, image: Extract<ObjectTarget, { kind: 'image' }>) {
  let s: number, e: number
  if (image.range) {
    // 引用图的区间不含宽度。先按原区间校验，失配时不能退回到另一张同路径图片。
    s = image.range.s
    e = image.range.e
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || s >= e || e > src.length) return null
    const token = src.slice(s, e)
    if (!/^!\[(?:\\.|[^\]\\\n])*\](?:\[(?:\\.|[^\]\\\n])*\])?$/.test(token) &&
        editImage(token, image.url, 0, () => '') !== '') return null
  } else {
    // 无 data-src 的 HTML 图：只比较同类图片。用原文不存在的标记取回匹配位置，
    // 防止 indexOf(token) 错指代码示例、注释或完全相同的前一张图。
    if (src.includes('\0')) return null
    const key = imageKey(image.url)
    let count = 0, length = 0
    const marked = mapImages(src, (token, info) => {
      if (image.htmlCount != null && !token.startsWith('<')) return token
      if (imageKey(info.url) !== key || count++ !== image.occurrence) return token
      length = token.length
      return '\0'
    })
    if (!length || (image.htmlCount != null && count !== image.htmlCount)) return null
    s = marked.indexOf('\0')
    e = s + length
  }
  const width = /^[ \t]*\{width=\d+\}/.exec(src.slice(e))
  e += width?.[0].length ?? 0
  return { s, e: e + (imageNote.exec(src.slice(e))?.[0].length ?? 0) }
}

/** 只在显式命令时计算一次原稿的 UTF-16 区间，分隔行与对象属于同一笔撤销。 */
export function objectChange(
  raw: string, start: number, next: number | undefined, target: ObjectTarget | { kind: 'block' }, action: ObjectAction,
): Change | null {
  if (start < 0 || start >= (next ?? raw.length) || (next ?? 0) > raw.length) return null
  const src = raw.slice(start, next).replace(/(?:\r?\n[ \t]*)+$/, '')
  if (!src) return null
  const end = start + src.length
  // 段落和表格的块起点可能在行首缩进之后。块级操作带上缩进，图片区间仍相对原块。
  const line = start === 0 ? 0 : raw.lastIndexOf('\n', start - 1) + 1
  if (/[^ \t]/.test(raw.slice(line, start)) || (next != null && end === next)) return null
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const gap = eol + eol
  const prefix = line && !/\n[ \t]*\r?\n$/.test(raw.slice(0, line)) ? eol : ''
  if (action === 'before') {
    return { start: line, end: line, text: prefix + '\u200b' + gap, placeholder: true }
  }
  if (target.kind === 'diagram') {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(src)?.[1]
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(src.slice(src.lastIndexOf('\n') + 1))?.[1]
    if (!fence || !close?.startsWith(fence) || !src.includes('\n')) return null
  }
  const suffix = next != null && !/^\r?\n[ \t]*\r?\n/.test(raw.slice(end, next)) ? eol : ''
  if (action === 'after') return { start: end, end, text: gap + '\u200b' + suffix, placeholder: true }
  if (target.kind === 'image') {
    const image = imageBounds(src, target)
    if (!image) return null
    const { s, e } = image
    if (/[^ \t]/.test(src.slice(0, s)) || /[^ \t]/.test(src.slice(e))) {
      // 不重写整个容器，否则原生编辑会一并规范化未选中行的换行符。
      return action === 'duplicate'
        ? { start: start + e, end: start + e, text: src.slice(s, e) }
        : { start: start + s, end: start + e, text: '' }
    }
  }
  if (target.kind === 'table' && target.html) {
    const [table] = htmlTableInfos(src)
    // 同一个 HTML 块可能有多个表、说明文字或外层容器。不能整块删掉。
    if (!table || /[^ \t\r\n]/.test(src.slice(0, table.openStart)) ||
      !/^(?:[ \t\r\n]|<!--\s*mo-cols:[\s\d,]+-->)*$/.test(src.slice(table.closeEnd))) return null
  }
  if (action === 'duplicate') return { start: end, end, text: gap + raw.slice(line, end) + suffix }
  if (next != null) {
    // 代码围栏可与上下段各只隔一个换行，删除后仍应留下两个独立段落。
    return { start: line, end: raw.lastIndexOf('\n', next - 1) + 1, text: prefix }
  }
  const separator = /(?:\r?\n){1,2}$/.exec(raw.slice(0, line))?.[0] ?? ''
  return { start: line - separator.length, end: raw.length, text: '' }
}
