import { srcModeOn } from './session'
import { proxy } from './instance'
import { createDebouncer, spellChunks } from '../editor-context'
import { configState } from '../settings/preferences'
import { englishMisses, zhMisses } from '../spell'
import { content, overlay } from '../app/dom'
import { invoke } from '@tauri-apps/api/core'

let spellGen = 0

/** 滚动/重挂后当前屏文字变了：防抖重算（旧标记先清，避免脱离块后漂移）。 */
const spellDebouncer = createDebouncer(380, () => scheduleSpell())
export function scheduleSpellSoon(ms = 380): void {
  if (!configState.prefs.spellcheck || srcModeOn) return
  spellDebouncer.trigger(ms)
}

export function scheduleSpell() {
  if (!configState.prefs.spellcheck || srcModeOn || proxy.ime.isComposing) {
    clearSpellMarks()
    return
  }
  const bag = spellPieces()
  if (!bag.text.trim()) {
    clearSpellMarks()
    return
  }
  const gen = ++spellGen
  clearSpellMarks()
  void (async () => {
    let ranges: { start: number; end: number }[] = []
    try {
      const sys = await systemSpellRanges(bag.text)
      if (gen !== spellGen) return
      ranges = [...sys, ...englishMisses(bag.text), ...zhMisses(bag.text)]
    } catch {
      if (gen !== spellGen) return
      ranges = [...englishMisses(bag.text), ...zhMisses(bag.text)]
    }
    if (gen !== spellGen) return
    clearSpellMarks()
    let n = 0
    for (const miss of ranges) {
      if (n >= 2000) break
      n += paintSpellRange(bag.pieces, miss.start, miss.end)
    }
  })()
}

function spellPieces(): { text: string; pieces: { node: Text; start: number; len: number }[] } {
  const pieces: { node: Text; start: number; len: number }[] = []
  let text = ''
  const blks = [...content.querySelectorAll<HTMLElement>('.blk')]
  for (const blk of blks) {
    const walker = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const parent = (node as Text).parentElement
      if (!parent || parent.closest('code, pre, .katex, .md-math')) continue
      const raw = node.textContent || ''
      if (!raw.trim()) continue
      if (text) text += '\n'
      pieces.push({ node: node as Text, start: text.length, len: raw.length })
      text += raw
    }
  }
  return { text, pieces }
}

/** 系统拼写接口单次最多 20000 字：按换行切成 ≤4000 字的小段，偏移还原为全文坐标。 */
async function systemSpellRanges(text: string): Promise<{ start: number; end: number }[]> {
  const out: { start: number; end: number }[] = []
  for (const { start: offset, end } of spellChunks(text)) {
    const chunk = text.slice(offset, end)
    const r = await invoke<{ system: boolean; ranges: [number, number][] }>('spellcheck_text', { text: chunk })
    if (!r.system) break // 非 macOS 没有系统词典，由本地词表处理
    for (const [start, len] of r.ranges) out.push({ start: offset + start, end: offset + start + len })
  }
  return out
}

function paintSpellRange(pieces: { node: Text; start: number; len: number }[], start: number, end: number): number {
  let n = 0
  const host = content.getBoundingClientRect()
  for (const piece of pieces) {
    const a = Math.max(start, piece.start)
    const b = Math.min(end, piece.start + piece.len)
    if (b <= a || !piece.node.isConnected) continue
    const range = document.createRange()
    range.setStart(piece.node, a - piece.start)
    range.setEnd(piece.node, b - piece.start)
    const rect = range.getBoundingClientRect()
    if (!rect.width) continue
    const mark = document.createElement('div')
    mark.className = 'spell-miss'
    mark.style.left = `${rect.left - host.left + content.scrollLeft}px`
    mark.style.top = `${rect.bottom - host.top + content.scrollTop - 2}px`
    mark.style.width = `${rect.width}px`
    overlay.appendChild(mark)
    n++
  }
  return n
}

function clearSpellMarks() {
  overlay.querySelectorAll('.spell-miss').forEach((n) => n.remove())
}
