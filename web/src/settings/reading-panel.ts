import { lazyPanel } from '../ui/lazy-panel'
import { openSettings } from '../app/actions'
import {
  READING_DOCK_KEY,
  READING_DOCK_WIDTH_KEY,
  readingDefaults,
  docLabel,
  rememberReading,
  applyReading,
  READING_DOCK_MIN,
} from './reading'
import { createReadingPopover } from '../ui'
import { configState } from './preferences'
import { cur } from '../documents/session'
import { updateDocInfo } from '../app/status'
import { editorState } from '../editor/session'

// 旧版停靠开关已下线（入口改为设置页外观 tab）：清掉遗留 key，避免启动即挂出关不掉的死面板。
try {
  localStorage.removeItem(READING_DOCK_KEY)
  localStorage.removeItem(READING_DOCK_WIDTH_KEY)
} catch {
  /* 隐私模式忽略 */
}
let readingDockPreferred = false
let readingDockWidth = 332
export let readingDocked = false

export const readingPanel = lazyPanel(() => createReadingPopover({
  getFavoriteFonts: () => configState.prefs.favoriteFonts,
  getDefaultFont: () => configState.prefs.defaultFont,
  getReading: () => cur()?.reading ?? readingDefaults(),
  getDefaults: readingDefaults,
  getLabel: docLabel,
  onChange: (r) => {
    const t = cur()
    if (!t) return
    t.reading = { ...r }
    rememberReading(t.path, t.reading)
    applyReading(t.reading)
    updateDocInfo()
  },
  onReset: () => {
    const t = cur()
    if (!t) return
    t.reading = readingDefaults()
    rememberReading(t.path, t.reading)
    applyReading(t.reading)
    updateDocInfo()
  },
  isDocked: () => readingDocked,
  onToggleDock: () => toggleReadingDock(),
  onClose: () => closeReadingPanel(),
}))

function readingButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('#icon-reading')
}

export function positionReadingPanel(): void {
  if (readingDocked) return
  const btn = readingButton()
  const topbar = document.querySelector<HTMLElement>('#topbar')
  const top = (btn?.getBoundingClientRect().bottom ?? topbar?.getBoundingClientRect().bottom ?? 48) + 8
  const right = btn ? Math.max(12, Math.round(window.innerWidth - btn.getBoundingClientRect().right)) : 16
  readingPanel.get().el.style.top = `${Math.round(top)}px`
  readingPanel.get().el.style.right = `${right}px`
}

function readingDockEl(): HTMLElement {
  return readingPanel.get().el
}

function ensureReadingDockHandle(): void {
  const el = readingDockEl()
  if (el.querySelector('.reading-dock-resize')) return
  const handle = document.createElement('div')
  handle.className = 'reading-dock-resize'
  handle.title = '拖动调整宽度'
  handle.onpointerdown = (e) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = readingDockWidth
    const max = Math.min(480, Math.max(260, window.innerWidth * 0.5))
    const move = (ev: PointerEvent): void => {
      readingDockWidth = Math.max(240, Math.min(max, startWidth + startX - ev.clientX))
      el.style.setProperty('--reading-dock-w', `${Math.round(readingDockWidth)}px`)
      editorState.v?.update()
    }
    const up = (): void => {
      localStorage.setItem(READING_DOCK_WIDTH_KEY, String(Math.round(readingDockWidth)))
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      editorState.v?.relayout()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  el.appendChild(handle)
}

export function syncReadingDockForWidth(): void {
  const should = readingDockPreferred && window.innerWidth >= READING_DOCK_MIN
  if (should !== readingDocked) applyReadingDock(should, false)
}

export function applyReadingDock(docked: boolean, persist = true): void {
  readingDocked = docked
  if (persist) {
    readingDockPreferred = docked
    localStorage.setItem(READING_DOCK_KEY, docked ? '1' : '0')
  }
  document.documentElement.dataset.readingDock = docked ? '1' : '0'
  const el = readingPanel.get().el
  el.style.setProperty('--reading-dock-w', `${Math.round(readingDockWidth)}px`)
  el.style.top = ''
  el.style.right = ''
  const area = document.querySelector<HTMLElement>('#workarea')
  if (docked && area) {
    el.classList.add('docked')
    ensureReadingDockHandle()
    area.appendChild(el)
  } else {
    el.classList.remove('docked')
    document.body.appendChild(el)
  }
  readingPanel.current?.refresh()
  if (!docked && readingPanel.visible) positionReadingPanel()
  requestAnimationFrame(() => {
    editorState.v?.relayout()
    editorState.v?.update()
  })
}

function toggleReadingDock(): boolean {
  applyReadingDock(!readingDocked)
  return readingDocked
}

export function closeReadingPanel(): void {
  readingPanel.current?.close()
  const btn = readingButton()
  btn?.classList.remove('active')
  btn?.setAttribute('aria-expanded', 'false')
}

export function openReadingPanel(): void {
  void openSettings('appearance')
}

export function toggleReadingPanel(): void {
  openReadingPanel()
}
