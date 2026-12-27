import { getCurrentWebview } from '@tauri-apps/api/webview'
import { openPath, openManyPaths } from '../documents/files'
import { renderStats } from './status'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { onCloseRequested } from '../documents/lifecycle'
import { openUrl } from '@tauri-apps/plugin-opener'

// --- FA.6：把 .md 文件拖进窗口 → 打开 -----------------------------------

export async function listenDragDrop() {
  try {
    await getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== 'drop') return
      const paths = event.payload.paths ?? []
      const md = paths.filter((p) => /\.(md|markdown|mdown|mkd)$/i.test(p))
      if (md.length) {
        // 一次拖入多篇：逐篇开新标签；首篇失败时短暂重试（授权注册有微小异步）。
        void (async () => {
          for (let i = 0; i < md.length; i++) {
            const p = md[i]!
            try {
              await openPath(p)
            } catch {
              await new Promise((r) => setTimeout(r, 50))
              try {
                await openPath(p)
              } catch (e) {
                renderStats(`没打开 ${p.split(/[\\/]/).pop() || p}：${String(e)}`)
              }
            }
          }
        })()
        return
      }
      // 非 markdown 文件：明确说一声，别让人以为"没反应"。
      if (paths.length > 0) {
        renderStats(`只支持打开 Markdown 文件（拖进来的是 ${paths[0]}）`)
      }
    })
  } catch (e) {
    renderStats(`拖放监听没装上：${String(e)}`)
  }
}

// --- 热启动（应用已运行时再双击 .md）------------------------------------

export async function listenOpenRequests() {
  await listen<string>('open-request', (event) => {
    // 队列里可能有同一批多选的其它文件；取走全部按序打开，不只处理事件里的第一个。
    void (async () => {
      try {
        const queued = await invoke<string[]>('take_pending_paths')
        await openManyPaths(queued.length ? queued : [event.payload])
      } catch {
        await openManyPaths([event.payload])
      }
    })()
  })
  // macOS 的 Opened 事件可能早于前端监听注册；补取一次启动队列，
  // 否则冷启动用“打开方式”仍然没有反应。
  const pending = await invoke<string[]>('take_pending_paths')
  if (pending.length) await openManyPaths(pending)
}

export async function listenClose() {
  await listen('close-requested', () => {
    void onCloseRequested()
  })
  // 告诉 Rust"关闭前确认"这套已经能接了 —— 在这之前，Rust 直接放行窗口关闭
  // （前端没起来时拦下来也没人处理，用户点 X 会毫无反应）。
  await invoke('set_close_ready')
}

/** 设为默认打开程序（只能引导，不能静默抢——见计划 17.3）。 */
export async function setDefaultApp() {
  const os = await invoke<string>('app_platform')
  if (os === 'windows') {
    try {
      // Win11 支持深链到本应用的条目；Win10 会忽略查询串，打开通用页面。
      await openUrl('ms-settings:defaultapps?registeredAppUser=墨')
    } catch (e) {
      renderStats(`打不开系统设置页：${String(e)}`)
    }
    return
  }
  renderStats(
    os === 'macos'
      ? 'macOS：在 Finder 里选中 .md → ⌘I →「打开方式」→「更改全部…」'
      : 'Linux：在系统「默认应用」里把「墨」设为 Markdown 的打开方式',
  )
}
