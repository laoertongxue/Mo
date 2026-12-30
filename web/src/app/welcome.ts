import { newDoc, beginEmptyEdit, doOpen, pickNotesRoot, setSidebarTab, fillWelcomeRecent } from './actions'
import { ui } from './dom'
import { proxy } from '../editor/instance'
import { docChars } from './status'
import { cur, tid } from '../documents/session'
import { editorState, enqueueTabEdit } from '../editor/session'
import { invoke } from '@tauri-apps/api/core'
import type { EditOut } from './types'
import { applyEdit } from '../editor/patch'
import { trashPanel } from '../documents/history'
import { inkMark } from './brand'

export const welcomeState = {
  /** 欢迎页只在冷启动空文档出现；点过新建/打开/开始编辑后本会话不再弹出。 */
  welcomeDismissed: false,
  /** 首屏挂好之后，后续 newDoc / 点入编辑才 dismiss 欢迎页。 */
  shellReady: false,
}

// 图片随文稿保存。完整编码 SVG，避免空格让 Markdown 提前截断地址。
const sampleArt = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="48"><rect width="160" height="48" rx="6" fill="#e6f2ed"/><text x="80" y="31" text-anchor="middle" font-size="18" fill="#205749">河岸来信</text></svg>`,
)

const SAMPLE_DOC = `# 第一段

清晨的渡口还没有人，第一班船正从对岸驶来。

试着选中「第一班船」加粗，或拖动段落左侧的手柄，换一换两段的顺序。

## 今天的行程

| 时间 | 地点 | 随手记 |
| --- | --- | --- |
| 06:30 | 渡口 | 看晨雾散开 |
| 09:00 | 老街 | 挑一张明信片 |

把光标放在表格最后一格，按 Tab 添一行。在右上角「更多」里切换页宽。

- [x] 拍下清晨的河面
- [ ] 整理今天的照片
- [ ] 给朋友写一封信

## 再试试公式和图片

点一下公式就能编辑。也可以打开[墨的使用指南](https://github.com/laoertongxue/Mo/blob/main/docs/guide.md)，了解更多写法。

$$
E=mc^2
$$

点击下面这张图可以调整大小和对齐。点击文末空白处继续写，保存后下次打开就能接着写。

![河岸来信](data:image/svg+xml,${sampleArt})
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
  host.querySelector('[data-welcome="trash"]')?.addEventListener('click', () => trashPanel.get().show())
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
    if (!host.hidden) host.hidden = true
    document.getElementById('scroller')?.classList.toggle('welcome-hidden', false)
    return
  }
  if (welcomeState.welcomeDismissed) {
    if (!host.hidden) host.hidden = true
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
  if (host.hidden === show) host.hidden = !show
  document.getElementById('scroller')?.classList.toggle('welcome-hidden', show)
  if (show) void fillWelcomeRecent()
}
