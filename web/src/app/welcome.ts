import { newDoc, beginEmptyEdit, doOpen, pickNotesRoot, setSidebarTab, fillWelcomeRecent } from './actions'
import { ui } from './dom'
import { proxy } from '../editor/instance'
import { docChars } from './status'
import { cur, tid } from '../documents/session'
import { editorState, enqueueTabEdit } from '../editor/session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from './types'
import { applyEdit } from '../editor/patch'
import { inkMark } from './brand'

export const welcomeState = {
  /** 欢迎页只在冷启动空文档出现；点过新建/打开/开始编辑后本会话不再弹出。 */
  welcomeDismissed: false,
  /** 首屏挂好之后，后续 newDoc / 点入编辑才 dismiss 欢迎页。 */
  shellReady: false,
}

const SAMPLE_DOC = `# 第一段

这一段可以改，里面有一个[链接](https://example.com)。

| 甲 | 乙 |
| --- | --- |
| 1 | 2 |

$$
e=mc^2
$$

![示意图](data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='40'%3E%3Crect width='120' height='40' fill='%23f4efe6'/%3E%3Ctext x='12' y='26' font-size='16' fill='%23333'%3E%E7%A4%BA%E6%84%8F%3C/text%3E%3C/svg%3E)
`

export function wireWelcome(): void {
  const host = ui.welcome
  if (!host) return
  host.querySelector('#welcome-title')?.replaceChildren(inkMark())
  document.querySelector('#shelf-head .brand-name')?.replaceChildren(inkMark())
  host.querySelector('[data-welcome="new"]')?.addEventListener('click', () => {
    const t = cur()
    const alreadyEmpty =
      !!t &&
      !t.path &&
      !t.dirty &&
      (typeof editorState.v === 'undefined' || editorState.v.metaCount() === 0 || docChars() === 0)
    const go = alreadyEmpty ? Promise.resolve() : newDoc()
    void go.then(() => {
      updateWelcome(true)
      proxy.ta.focus()
      beginEmptyEdit()
    })
  })
  host.querySelector('[data-welcome="open"]')?.addEventListener('click', () => void doOpen())
  host.querySelector('[data-welcome="sample"]')?.addEventListener('click', () => {
    const t = cur()
    const alreadyEmpty =
      !!t &&
      !t.path &&
      !t.dirty &&
      (typeof editorState.v === 'undefined' || editorState.v.metaCount() === 0 || docChars() === 0)
    const go = alreadyEmpty ? Promise.resolve() : newDoc()
    void go.then(async () => {
      updateWelcome(true)
      beginEmptyEdit()
      const tab = tid()
      await enqueueTabEdit(tab, async () => {
        const out = await invoke<EditOut>('edit', {
          tab,
          start: 0,
          end: 0,
          text: SAMPLE_DOC,
        })
        applyEdit(out, false, tab)
      })
    })
  })
  host.querySelector('[data-welcome="folder"]')?.addEventListener('click', () => void chooseLibrary())
}

/** 欢迎页、菜单和命令面板都在选定文件夹后才展开书架。 */
export async function chooseLibrary() {
  if (!await pickNotesRoot()) return
  setSidebarTab('files')
  updateWelcome()
}

export function updateWelcome(forceHide = false): void {
  const host = ui.welcome
  if (!host) return
  if (forceHide) {
    welcomeState.welcomeDismissed = true
    host.hidden = true
    document.getElementById('scroller')?.classList.toggle('welcome-hidden', false)
    return
  }
  if (welcomeState.welcomeDismissed) {
    host.hidden = true
    document.getElementById('scroller')?.classList.toggle('welcome-hidden', false)
    return
  }
  const t = cur()
  const emptyUntitled =
    !!t &&
    !t.path &&
    !t.dirty &&
    (typeof editorState.v === 'undefined' || editorState.v.metaCount() === 0 || docChars() === 0)
  const show = !t || emptyUntitled
  host.hidden = !show
  document.getElementById('scroller')?.classList.toggle('welcome-hidden', show)
  if (show) void fillWelcomeRecent()
}
