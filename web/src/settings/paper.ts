/** 外观只保存在本机，不写入 Markdown、笔记库或导出文件。 */
export const papers = [
  ['system', '跟随系统'],
  ['light', '纸白'],
  ['warm', '暖纸'],
  ['dark', '夜墨'],
] as const

export type Paper = (typeof papers)[number][0]

export function paperPreference(value: string | null): Paper {
  return papers.find(([id]) => id === value)?.[0] ?? 'system'
}

export function resolvePaper(value: Paper, dark: boolean): Exclude<Paper, 'system'> {
  if (value !== 'system') return value
  return dark ? 'dark' : 'light'
}
