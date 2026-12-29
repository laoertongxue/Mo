import type { ReadingView } from '../ui'
import { layoutState, relayoutSoon } from '../app/layout'
import { cur } from '../documents/session'
import { dailyReading } from './typography'
import { bodyFontCss } from './fonts'
import { configState } from './preferences'

// --- 当前文档的阅读排版 --------------------------------------------------
// 阅读字号/版心不是全局设置：按文件路径记住，切换标签时各自恢复。
const READING_KEY = 'md-reading-views'
export const READING_DOCK_KEY = 'md-reading-dock'
export const READING_DOCK_WIDTH_KEY = 'md-reading-dock-width'
export const READING_DOCK_MIN = 900
export let readingViews: Record<string, ReadingView> = loadReadingViews()

function loadReadingViews(): Record<string, ReadingView> {
  try {
    const raw = localStorage.getItem(READING_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Partial<ReadingView>>
    const out: Record<string, ReadingView> = {}
    for (const [path, r] of Object.entries(parsed)) {
      if (!path || !r) continue
      const fontSize = Number(r.fontSize)
      const colWidth = Number(r.colWidth)
      if (fontSize >= 10 && fontSize <= 48 && colWidth >= 400 && colWidth <= 1200) {
        const lineHeight = Number(r.lineHeight)
        const paraGap = Number(r.paraGap)
        out[path] = {
          fontSize,
          colWidth,
          fontFamily: typeof r.fontFamily === 'string' ? r.fontFamily : '',
          lineHeight: lineHeight >= 1.2 && lineHeight <= 2.4 ? lineHeight : dailyReading.lineHeight,
          paraGap: paraGap >= 0 && paraGap <= 48 ? paraGap : dailyReading.paraGap,
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function saveReadingViews(): void {
  try {
    localStorage.setItem(READING_KEY, JSON.stringify(readingViews))
  } catch {
    /* 隐私模式等场景忽略 */
  }
}

export function readingDefaults(): ReadingView {
  const { fontSize, colWidth, lineHeight, paraGap } = dailyReading
  return { fontSize, colWidth, lineHeight, paraGap, fontFamily: '' }
}

export function readingForPath(path: string): ReadingView {
  return (path && readingViews[path]) || readingDefaults()
}

export function rememberReading(path: string, r: ReadingView): void {
  if (!path) return
  readingViews[path] = { ...r }
  saveReadingViews()
}

export function applyReading(r: ReadingView, relayout = true): void {
  document.documentElement.style.setProperty('--md-font-size', `${r.fontSize}px`)
  document.documentElement.style.setProperty('--md-col-w', `${r.colWidth}px`)
  document.documentElement.style.setProperty('--md-line-h', `calc(var(--md-font-size) * ${r.lineHeight || dailyReading.lineHeight})`)
  document.documentElement.style.setProperty('--md-gap', `${r.paraGap ?? dailyReading.paraGap}px`)
  document.documentElement.style.setProperty('--md-body-font', bodyFontCss(r.fontFamily, configState.prefs.defaultFont))
  layoutState.lastColWidth = r.colWidth
  if (relayout) relayoutSoon(80)
}

/** 当前文档在设置面板里的标题。 */
export function docLabel(): string {
  const t = cur()
  if (!t?.path) return '未命名文档'
  return t.path.split(/[\\/]/).pop() || t.path
}
