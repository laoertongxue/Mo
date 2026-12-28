import type { ReadingView } from './types'

// 预设只组合本篇已有的四项排版参数。字体和继承关系独立，旧文稿无需迁移。
export const readingPresets = [
  { label: '紧凑', fontSize: 15, lineHeight: 1.6, paraGap: 12, colWidth: 640 },
  { label: '日常', fontSize: 16.5, lineHeight: 1.8, paraGap: 16, colWidth: 680 },
  { label: '舒展', fontSize: 18, lineHeight: 1.9, paraGap: 20, colWidth: 744 },
] as const
export const columnWidths = [640, 680, 744, 820]
export const defaultMeasure = readingPresets[1].colWidth

type Preset = typeof readingPresets[number]

export function withPreset(view: ReadingView, { fontSize, lineHeight, paraGap, colWidth }: Preset): ReadingView {
  return { ...view, fontSize, lineHeight, paraGap, colWidth }
}

export function matchesPreset(view: ReadingView, preset: Preset): boolean {
  return view.fontSize === preset.fontSize && view.lineHeight === preset.lineHeight &&
    view.paraGap === preset.paraGap && view.colWidth === preset.colWidth
}
