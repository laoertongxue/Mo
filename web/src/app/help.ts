import { availableChords, canPromote, readCommands, storeCommands, storeTyporaShortcuts } from '../command-preferences'
import { openModal } from '../ui/modal'
import { navigationKeys, paintShortcutChrome, setNavigationKeys, shortcutLabel } from '../shortcuts'
import { proxy } from '../editor/instance'
import type { CommandItem } from '../ui'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { srcMode } from './dom'
import { dragPlain } from '../editor/selection'
import { renderStats } from './status'
import { inkMark, MO_MOTTO } from './brand'

export let revealPhrase = '在访达中显示'

export function applyRevealPhrase(os: string, baseCommands: CommandItem[]): void {
  revealPhrase = os === 'windows' ? '在资源管理器中显示' : os === 'linux' ? '在文件管理器中显示' : '在访达中显示'
  document.querySelectorAll<HTMLButtonElement>('button[data-cmd="reveal-in-finder"]').forEach((b) => {
    b.textContent = revealPhrase
  })
  const item = baseCommands.find((c) => c.id === 'reveal-in-finder')
  if (item) item.label = revealPhrase
}

function showNote(title: string, body: HTMLElement): void {
  const back = document.createElement('div')
  back.className = 'modal-back'
  const box = document.createElement('div')
  box.className = 'modal-box'
  box.classList.add('tool-help')
  box.setAttribute('aria-label', title)
  const h = document.createElement('h2')
  h.textContent = title
  const close = document.createElement('button')
  close.type = 'button'
  close.textContent = '关闭'
  const dismiss = () => {
    back.remove()
    dispose()
  }
  close.onclick = dismiss
  box.append(h, body, close)
  back.appendChild(box)
  back.addEventListener('click', (e) => {
    if (e.target === back) dismiss()
  })
  document.body.appendChild(back)
  const dispose = openModal(box, dismiss, body.querySelector('input') ?? close)
}

export async function showAbout(): Promise<void> {
  let ver = ''
  try {
    ver = await invoke<string>('app_version')
  } catch {
    ver = ''
  }
  const body = document.createElement('div')
  body.className = 'mo-about'
  const name = document.createElement('div')
  name.className = 'mo-about-name'
  name.append(inkMark(), 'Mo')
  const motto = document.createElement('p')
  motto.className = 'mo-about-motto'
  motto.textContent = MO_MOTTO
  const p = document.createElement('p')
  p.textContent = [ver && `v${ver}`, '为中文写作设计的本地开源 Markdown 编辑器'].filter(Boolean).join(' · ')
  const a = document.createElement('button')
  a.type = 'button'
  a.textContent = '查看版本说明与下载'
  a.onclick = () => void openUrl('https://github.com/laoertongxue/Mo/releases')
  const intro = document.createElement('p')
  intro.textContent = '在本地写长文、排图表，重开文稿时接着写。随时查看保存详情，导出前检查缺图和链接。支持 PDF、Word、HTML 和 PNG。'
  body.append(name, motto, p, intro)
  if (ver.includes('-')) {
    const note = document.createElement('p')
    note.textContent = '当前为预发布版，请备份重要文稿。'
    body.append(note)
  }
  body.append(a)
  showNote('关于墨', body)
}

export async function applyTyporaShortcuts(enabled: boolean): Promise<void> {
  // 原生加速键先于 WebView 接收按键，菜单重建成功后再切换网页端。
  if (isTauri()) await invoke('refresh_app_menu', { typoraShortcuts: enabled })
  setNavigationKeys(enabled)
  paintShortcutChrome()
}

export function showShortcuts(baseCommands: CommandItem[]): void {
  const body = document.createElement('div')
  const field = document.createElement('input')
  field.type = 'search'
  field.placeholder = '搜索操作或按键'
  field.setAttribute('aria-label', field.placeholder)
  const list = document.createElement('div')
  list.className = 'shortcut-list'
  list.tabIndex = 0
  list.setAttribute('aria-label', '快捷键列表')
  const prefs = readCommands(baseCommands)
  const chords = availableChords(baseCommands)
  const feedback = document.createElement('span')
  feedback.role = 'status'
  feedback.textContent = '☆ 置顶命令，点键位可自定义'
  const profile = document.createElement('select')
  profile.setAttribute('aria-label', '导航快捷键方案')
  profile.title = '切换墨和 Typora 的导航快捷键，保留自定义键位'
  profile.add(new Option('墨 · 默认', 'mo'))
  profile.add(new Option('Typora', 'typora'))
  profile.value = navigationKeys['quick-open'] ? 'typora' : 'mo'
  profile.onchange = async () => {
    const enabled = profile.value === 'typora'
    profile.disabled = true
    try {
      await applyTyporaShortcuts(enabled)
      const open = shortcutLabel('CmdOrCtrl+Shift+O')
      const jump = shortcutLabel('CmdOrCtrl+J')
      feedback.textContent = enabled ? `${open} 快速打开 · ${jump} 定位选区` : `${open} 大纲 · ${jump} 快速跳转`
      if (!storeTyporaShortcuts(enabled)) feedback.textContent = '仅本次生效，无法保存偏好'
      renderList()
    } catch {
      profile.value = navigationKeys['quick-open'] ? 'typora' : 'mo'
      feedback.textContent = '菜单更新失败，已保留原键位'
    } finally {
      profile.disabled = false
      if (profile.isConnected) profile.focus()
    }
  }
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.textContent = '清空最近'
  clear.disabled = !prefs.recent.length
  clear.onclick = () => {
    if (!storeCommands({ ...prefs, recent: [] })) {
      feedback.textContent = '无法保存偏好'
      return
    }
    prefs.recent = []
    clear.disabled = true
    feedback.textContent = '已清空最近使用的命令'
  }
  const line = document.createElement('div')
  line.className = 'shortcut-options'
  line.append(profile, feedback, clear)
  const groups = new Map<string, HTMLElement>()
  const rows: { row: HTMLElement; text: string; id?: string }[] = []
  function add(group: string, label: string, hint: string, id?: string) {
    let section = groups.get(group)
    if (!section) {
      section = document.createElement('section')
      const heading = document.createElement('h3')
      heading.textContent = group
      section.append(heading)
      groups.set(group, section)
      list.append(section)
    }
    const row = document.createElement('div')
    const key = document.createElement('kbd')
    key.textContent = hint
    if (id && canPromote(id)) {
      const pin = document.createElement('button')
      pin.type = 'button'
      pin.className = 'shortcut-pin'
      pin.setAttribute('aria-label', '常用命令 · ' + label)
      const paintPin = () => {
        const pinned = prefs.pinned.includes(id)
        pin.textContent = pinned ? '★' : '☆'
        pin.setAttribute('aria-pressed', String(pinned))
        pin.title = pinned ? '取消置顶' : '在命令面板置顶'
      }
      paintPin()
      pin.onclick = () => {
        const pinned = prefs.pinned.includes(id) ? prefs.pinned.filter(x => x !== id) : [...prefs.pinned, id]
        if (pinned.length > 5) { feedback.textContent = '最多置顶 5 项，请先取消一项'; return }
        if (!storeCommands({ ...prefs, pinned })) { feedback.textContent = '无法保存偏好'; return }
        prefs.pinned = pinned
        paintPin()
        feedback.textContent = pinned.includes(id) ? '已在命令面板置顶' : '已取消置顶'
      }
      const assign = document.createElement('button')
      assign.type = 'button'
      assign.className = 'shortcut-assign'
      assign.setAttribute('aria-label', '自定义快捷键 · ' + label)
      const paintKey = () => {
        assign.textContent = prefs.keys[id] ? shortcutLabel(prefs.keys[id]!) : hint || '添加'
        assign.title = hint ? '原快捷键 ' + hint + ' 仍可用' : '添加快捷键'
      }
      paintKey()
      assign.onclick = () => {
        const select = document.createElement('select')
        select.setAttribute('aria-label', '选择附加快捷键 · ' + label)
        select.add(new Option(hint ? '默认 ' + hint : '未设置', ''))
        const used = new Set(Object.values(prefs.keys))
        for (const chord of chords) {
          const option = new Option(shortcutLabel(chord), chord)
          option.disabled = used.has(chord) && chord !== prefs.keys[id]
          select.add(option)
        }
        select.value = prefs.keys[id] ?? ''
        const finish = () => select.replaceWith(assign)
        select.onblur = finish
        select.onchange = () => {
          const keys = { ...prefs.keys }
          if (select.value) keys[id] = select.value
          else delete keys[id]
          if (storeCommands({ ...prefs, keys })) {
            prefs.keys = keys
            paintKey()
            feedback.textContent = select.value ? '已添加，默认键位保留' : '已恢复默认'
          } else feedback.textContent = '无法保存偏好'
          finish()
          assign.focus()
        }
        assign.replaceWith(select)
        select.focus()
      }
      row.append(pin, label, assign)
    } else row.append(label, key)
    section.append(row)
    rows.push({ row, id, text: [group, label, hint].join(' ').toLowerCase() })
  }
  const empty = document.createElement('p')
  empty.textContent = '没有匹配的快捷键'
  empty.hidden = true
  empty.setAttribute('role', 'status')
  function renderList() {
    groups.clear()
    rows.length = 0
    list.replaceChildren()
    // 系统剪贴板命令不通过命令面板执行。
    for (const [label, key] of [['撤销','Z'], ['重做','Shift+Z'], ['剪切','X'], ['复制','C'], ['粘贴','V'], ['全选','A']] as const) {
      add('编辑', label, shortcutLabel('CmdOrCtrl+' + key))
    }
    for (const c of baseCommands) {
      if (c.hint || canPromote(c.id)) add(c.group, c.label, c.hint ?? '', c.id)
    }
    list.append(empty)
    filter()
  }
  function filter() {
    const query = field.value.trim().toLowerCase()
    for (const { row, text, id } of rows) {
      const custom = id && prefs.keys[id] ? shortcutLabel(prefs.keys[id]!).toLowerCase() : ''
      row.hidden = !text.includes(query) && !custom.includes(query)
    }
    for (const section of groups.values()) section.hidden = !section.querySelector('div:not([hidden])')
    empty.hidden = rows.some(({ row }) => !row.hidden)
    list.scrollTop = 0
  }
  field.oninput = filter
  renderList()
  body.append(field, line, list)
  showNote('快捷键', body)
}

export async function lookUpSelection(): Promise<void> {
  let text = ''
  if (document.activeElement === srcMode) {
    const a = srcMode.selectionStart ?? 0
    const b = srcMode.selectionEnd ?? a
    if (srcMode.pages?.active) {
      const r = srcMode.pages.selection()
      text = await srcMode.pages.read(r.start,r.end)
    } else text = srcMode.value.slice(Math.min(a, b), Math.max(a, b))
  } else {
    const a = proxy.ta.selectionStart ?? 0
    const b = proxy.ta.selectionEnd ?? a
    text = proxy.ta.value.slice(Math.min(a, b), Math.max(a, b))
    if (!text.trim() && dragPlain.trim()) text = dragPlain
  }
  const phrase = text.trim()
  if (!phrase) {
    renderStats('先选中要查询的文字')
    return
  }
  try {
    await invoke('lookup_text', { text: phrase })
  } catch (e) {
    renderStats(String(e).replace(/^Error:\s*/, ''))
  }
}
