import type { Tab } from './app/types'

export function documentName(t: Tab | null): string {
  return t?.path ? t.path.split(/[\\/]/).pop()! : t?.draftTitle || '未命名'
}

export function titleStem(name: string): string {
  return name.replace(/\.(md|markdown|mdown|mkd)$/i, '') || name
}

export function titleError(name: string): string {
  if (!name) return ''
  if (/[/\\:\p{Cc}]/u.test(name) || name === '.' || name === '..')
    return '请输入文件名，保存时再选择文件夹'
  return ''
}
