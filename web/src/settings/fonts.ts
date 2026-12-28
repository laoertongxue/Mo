import { invoke, isTauri } from '@tauri-apps/api/core'
import { isMac } from '../shortcuts'
import { syncReadingSelect } from './controls'

export const suggestedFonts = ['HarmonyOS Sans SC', 'MiSans']
export const DEFAULT_BODY_FONT = fontStack('HarmonyOS Sans SC')
export const SYSTEM_BODY_FONT = 'var(--md-font)'
export type FontFamily = [name: string, label: string]

const presets: FontFamily[] = [
  ['Songti SC, SimSun, serif', '宋体'],
  ['Georgia, "Iowan Old Style", serif', 'Georgia'],
  ['Palatino, "Palatino Linotype", serif', '帕拉提诺'],
  ['ui-sans-serif, sans-serif', '黑体'],
]

// 只接受单个家族名。旧文稿里的 CSS 字体栈仍沿用原值。
export function validFamily(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 128 &&
    name === name.trim() && !name.startsWith('.') && !/["\\,;{}<>\x00-\x1f]/.test(name)
}

export function fontStack(name: string): string {
  return validFamily(name) ? `"${name}", sans-serif` : ''
}

function localName(stack: string): string | undefined {
  return /^"([^"]+)", sans-serif$/.exec(stack)?.[1]
}

export function loadDefaultFont(raw: string | null): string {
  if (raw && (raw === SYSTEM_BODY_FONT || presets.some(([value]) => value === raw) || validFamily(localName(raw)))) return raw
  return DEFAULT_BODY_FONT
}

// 空值始终代表继承，不能把计算出的全局值写回单篇偏好。
// 用系统字体栈兜底，不要求未安装指定字体的设备下载字体文件。
export function bodyFontCss(override: string, global = DEFAULT_BODY_FONT): string {
  const stack = override || global || DEFAULT_BODY_FONT
  const family = localName(stack)
  return family && validFamily(family) ? `"${family}", ${SYSTEM_BODY_FONT}` : stack
}

export function loadFavoriteFonts(raw: string | null): string[] {
  try {
    const names: unknown = raw && JSON.parse(raw)
    if (Array.isArray(names)) return [...new Set(names.filter(validFamily))]
  } catch { /* 无效的旧设置回到建议列表 */ }
  return [...suggestedFonts]
}

const labels = new Map([['HarmonyOS Sans SC', '鸿蒙黑体'], ['MiSans', '小米 MiSans']])
const detected = new Map<string, boolean>()

// WebKit 的 document.fonts.check 对不存在的家族也可返回 true。
// 用两种差异明显的后备字体对比实际 DOM 宽度，只检查快捷列表中的少量名字。
function available(name: string): boolean {
  if (!validFamily(name)) return false
  const known = detected.get(name)
  if (known !== undefined) return known
  const span = document.createElement('span')
  span.style.cssText = 'position:fixed;visibility:hidden;white-space:pre;font-size:32px;left:0;top:0'
  span.textContent = '雨后，明月。Wim 01238'
  document.body.append(span)
  const width = (fallback: string) => {
    span.style.fontFamily = `"${name}", ${fallback}`
    return span.getBoundingClientRect().width
  }
  const w = width('monospace')
  const found = w > 0 && w === width('serif')
  span.remove()
  detected.set(name, found)
  return found
}

export function fontLabel(stack: string): string {
  if (stack === SYSTEM_BODY_FONT) return '系统字体'
  const preset = presets.find(([value]) => value === stack)
  if (preset) return preset[1]
  const family = localName(stack)
  if (!family) return stack.split(',')[0].trim()
  const label = labels.get(family) ?? family
  return available(family) ? label : `${label}（未安装）`
}

export function syncFontChoices(
  select: HTMLSelectElement, current: string, favorites = suggestedFonts, inherit: string | null = DEFAULT_BODY_FONT,
): void {
  const options: HTMLOptionElement[] = []
  if (inherit !== null) options.push(new Option(`跟随全局 · ${fontLabel(inherit)}`, ''))
  const names = new Set(favorites)
  // 即使全局字体未收藏，也可以把它显式固定给某篇文稿。
  const globalFamily = inherit && localName(inherit)
  if (globalFamily) names.add(globalFamily)
  for (const name of names) {
    if (available(name)) options.push(new Option(labels.get(name) ?? name, fontStack(name)))
  }
  options.push(new Option('系统字体', SYSTEM_BODY_FONT))
  for (const [stack, label] of presets) options.push(new Option(label, stack))
  select.replaceChildren(...options)
  syncReadingSelect(select, current, fontLabel(current))
}

/** 只在用户展开字体管理时查询系统，不在编辑器启动时枚举字体。 */
export async function localFontFamilies(): Promise<FontFamily[]> {
  detected.clear()
  const result: FontFamily[] = isMac() && isTauri() ? await invoke('installed_font_families') : []
  const items = new Map<string, string>()
  for (const [name, label] of result) {
    if (!validFamily(name)) continue
    items.set(name, labels.get(name) ?? label)
    detected.set(name, true)
  }
  if (!items.size) {
    for (const name of [...suggestedFonts, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'SimSun', 'Kaiti SC', 'Georgia', 'Arial']) {
      if (available(name)) items.set(name, labels.get(name) ?? name)
    }
  }
  return [...items].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
}

export function matchingFonts(fonts: FontFamily[], query: string, favorites: string[]): FontFamily[] {
  const term = query.trim().toLowerCase()
  const pins = new Set(favorites)
  const matches = fonts.filter(([name, label]) => `${label} ${name}`.toLowerCase().includes(term))
  return matches.sort(([a], [b]) => Number(pins.has(b)) - Number(pins.has(a)))
}
