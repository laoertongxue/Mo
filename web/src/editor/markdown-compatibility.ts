import { editImage, type ImageOccurrence } from './image-tools.ts'
import { addsWidthComment, tableSetColWidth, withImageWidth } from '../markup-edit.ts'

export const rewritePrompts = {
  merge: {
    message: '合并单元格会把整张 Markdown 表格改写为 HTML。各格内容按从左到右、从上到下的顺序分行保留。部分阅读器可能无法显示这张表。撤销可恢复原文。',
    action: '转为 HTML 并合并',
  },
  image: {
    message: '保存宽度会把这张图片的 Markdown 标记改写为 HTML（<img>）。图片文件不变，部分阅读器可能不显示图片或忽略宽度。撤销可恢复原文。',
    action: '转为 HTML 并设置宽度',
  },
  columns: {
    message: '墨会在表格后添加一行列宽注释（<!-- mo-cols: … -->）。如果是 HTML 表格，还会更新表内的列宽设置。其他编辑器可能忽略列宽或显示注释。撤销可恢复原文。',
    action: '写入列宽',
  },
}

export type RewriteNotice = keyof typeof rewritePrompts
export type BlockRewrite = { text: string; notice?: RewriteNotice }

// 只看这一次真正命中的图片。块内可能混有同一路径的 Markdown 和 HTML 图片。
export function imageWidthChange(src: string, url: string, occurrence: ImageOccurrence, width: number): BlockRewrite {
  let notice: RewriteNotice | undefined
  const text = editImage(src, url, occurrence, token => {
    if (typeof occurrence !== 'number') {
      if (!Number.isFinite(width)) return token
      const px = Math.max(32, Math.min(1600, Math.round(width)))
      return token.replace(/\{width=\d+\}$/, '') + '{width=' + px + '}'
    }
    const next = withImageWidth(token, '', width)
    if (token.startsWith('!') && next.startsWith('<img')) notice = 'image'
    return next
  })
  return { text, notice }
}

export function columnWidthChange(src: string, col: number, width: number, table: number): BlockRewrite {
  const text = tableSetColWidth(src, col, width, table)
  return { text, notice: text !== src && addsWidthComment(src, table) ? 'columns' : undefined }
}
