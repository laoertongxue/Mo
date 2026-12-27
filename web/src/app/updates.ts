import { openModal } from '../ui/modal'
import { configState } from '../settings/preferences'
import { applyAutosave, insertBanner } from '../documents/drafts'
import { invoke } from '@tauri-apps/api/core'
import { renderStats, reportFailure } from './status'
import { listen } from '@tauri-apps/api/event'
import { compareSemver } from '../shell-flow'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'

let startupNoticesDone = false

export function maybeStartupNotices(): void {
  if (startupNoticesDone) return
  startupNoticesDone = true
  queueMicrotask(() => void checkUpdates(false))
}

export function offerAutosaveOnce(): void {
  if (configState.settings.autosave_secs !== 0) return
  if (document.getElementById('draft-banner') || document.getElementById('autosave-ask')) return
  try {
    if (localStorage.getItem('md-autosave-asked')) return
  } catch {
    return
  }
  showAutosaveAsk()
}

function showAutosaveAsk(): void {
  if (document.getElementById('autosave-ask') || document.getElementById('draft-banner')) return
  try {
    localStorage.setItem('md-autosave-asked', '1')
  } catch {
    /* */
  }
  const bar = document.createElement('div')
  bar.id = 'autosave-ask'
  const title = document.createElement('strong')
  title.textContent = '自动保存'
  const msg = document.createElement('span')
  msg.textContent = '现在关着。打开后，每 10 秒保存已命名的文稿。未命名文稿仍由草稿保护。'
  const on = document.createElement('button')
  on.type = 'button'
  on.textContent = '打开'
  on.onclick = async () => {
    if (on.disabled) return
    on.disabled = keep.disabled = true
    const settings = configState.settings
    try {
      await invoke('save_settings', { settings: { ...settings, autosave_secs: 10 } })
      if (configState.settings !== settings) return bar.remove()
      settings.autosave_secs = 10
      applyAutosave()
      bar.remove()
      renderStats('自动保存已打开，间隔 10 秒')
    } catch (e) {
      on.disabled = keep.disabled = false
      msg.textContent = '设置写入失败，自动保存仍关闭。可重新尝试。'
      reportFailure(`无法开启自动保存：${String(e)}`)
    }
  }
  const keep = document.createElement('button')
  keep.type = 'button'
  keep.textContent = '保持关闭'
  keep.onclick = () => {
    bar.remove()
    try {
      localStorage.setItem('md-autosave-asked', '1')
    } catch {
      /* */
    }
  }
  bar.append(title, msg, on, keep)
  insertBanner(bar)
}

/** 下载更新：状态提示条 + 进度事件 + 取消按钮；完成后由调用方让用户决定显示文件。 */
async function downloadUpdateWithProgress(url: string): Promise<string> {
  if (document.getElementById('update-toast')) throw new Error('已有更新正在下载')
  const el = document.createElement('div')
  el.id = 'update-toast'
  el.setAttribute('role', 'status')
  el.setAttribute('aria-live', 'polite')
  const msg = document.createElement('span')
  msg.textContent = '正在下载更新… 0%'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = '取消'
  el.append(msg, cancel)
  document.body.appendChild(el)
  let cancelled = false
  let unlisten: (() => void) | undefined
  cancel.disabled = true
  try {
    unlisten = await listen<[number, number | null]>('update-download-progress', (ev) => {
      if (cancelled) return
      const [got, total] = ev.payload || [0, null]
      if (total && total > 0) {
        const pct = Math.max(0, Math.min(100, Math.round((got / total) * 100)))
        msg.textContent = `正在下载更新… ${pct}%（${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB）`
      } else {
        msg.textContent = `正在下载更新… ${(got / 1048576).toFixed(1)} MB`
      }
    })
    cancel.onclick = () => {
      if (cancelled) return
      cancelled = true
      cancel.disabled = true
      msg.textContent = '正在取消更新下载…'
      void invoke('cancel_update_download').catch(() => {
        cancelled = false
        cancel.disabled = false
        msg.textContent = '取消失败，下载仍在进行，可重试'
      })
    }
    cancel.disabled = false
    return await invoke<string>('download_update', { url })
  } catch (e) {
    if (cancelled) throw new Error('已取消下载更新')
    throw e
  } finally {
    el.remove()
    unlisten?.()
  }
}

export async function checkUpdates(manual: boolean): Promise<void> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)
  try {
    const res = await fetch('https://api.github.com/repos/laoertongxue/Mo/releases/latest', { signal: controller.signal })
    if (!res.ok) throw new Error(String(res.status))
    const data = (await res.json()) as {
      tag_name?: string
      assets?: ReleaseAsset[]
    }
    const latest = (data.tag_name || '').replace(/^v/, '')
    const cur = await invoke<string>('app_version')
    if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(latest)) throw new Error('无法识别发布版本')
    if (compareSemver(latest, cur) <= 0) {
      if (manual) renderStats('已是最新版本')
      return
    }
    const [os, arch] = await Promise.all([invoke<string>('app_platform'), invoke<string>('app_arch')])
    const packages = compatiblePackages(data.assets || [], os, arch)
    const platform = os === 'macos' ? 'macOS' : os === 'windows' ? 'Windows' : os === 'linux' ? 'Linux' : os
    const target = `${platform} ${arch}`
    const single = packages.length === 1 ? packages[0] : undefined
    const reminder = single && (os === 'windows' || os === 'linux') ? '，请先核对原安装格式' : ''
    reportFailure(`有新版本 ${latest}（${target}）${reminder}`, {
      label: single ? `下载 ${single.format}` : packages.length ? '选择安装包' : '打开发布页',
      run: async () => {
        if (!packages.length) {
          void openUrl('https://github.com/laoertongxue/Mo/releases')
          return
        }
        const url = single?.url ?? (await choosePackage(target, packages))
        if (!url) return
        void downloadUpdateWithProgress(url)
          .then((p) => {
            renderStats(`已下载到 ${p}`)
            // 不再自动打开安装包：由用户决定在文件夹里查看/自行启动。
            reportFailure(`更新已下载到：${p}`, {
              label: '在文件夹中显示',
              run: () => void revealItemInDir(p).catch(() => undefined),
            })
          })
          .catch((e) => {
            const text = String(e).replace(/^Error:\s*/, '')
            if (text.includes('已取消下载更新')) renderStats('已取消下载更新（未留下半成品）')
            else reportFailure(`下载失败：${text}`)
          })
      },
    })
  } catch (e) {
    if (manual) reportFailure(controller.signal.aborted ? '检查更新超时，请检查网络后重试' :
      `检查更新失败：${String(e).replace(/^Error:\s*/, '')}`, { label: '重试', run: () => void checkUpdates(true) })
  } finally {
    clearTimeout(timeout)
  }
}

type ReleaseAsset = { name: string; browser_download_url: string }
type UpdatePackage = { format: string; url: string }

function compatiblePackages(assets: ReleaseAsset[], os: string, arch: string): UpdatePackage[] {
  // 匹配 release.yml 归一化后的架构后缀。未知架构不回退到 x64。
  const arm = ['aarch64', 'arm64']
  const x64 = ['x86_64', 'x64', 'amd64', 'intel']
  const aliases = arm.includes(arch) ? arm : x64.includes(arch) ? x64 : []
  if (!aliases.length) return []
  const formats: Record<string, [string, string][]> = {
    windows: [['.msi', 'MSI'], ['-setup.exe', 'NSIS (.exe)']],
    linux: [['.deb', 'DEB'], ['.appimage', 'AppImage']],
    macos: [['.dmg', 'DMG']],
  }
  const packages: UpdatePackage[] = []
  for (const [suffix, format] of formats[os] ?? []) {
    const asset = assets.find(({ name }) => {
      const n = name.toLowerCase()
      if (!n.endsWith(suffix)) return false
      const base = n.slice(0, -suffix.length)
      return aliases.some((cpu) => base.endsWith('_' + cpu) || base.endsWith('-' + cpu))
    })
    if (asset?.browser_download_url) packages.push({ format, url: asset.browser_download_url })
  }
  return packages
}

function choosePackage(target: string, packages: UpdatePackage[]): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.createElement('div')
    back.className = 'modal-back'
    const box = document.createElement('div')
    box.className = 'modal-box'
    box.setAttribute('aria-label', '选择更新安装包')
    const text = document.createElement('p')
    text.textContent = `${target} · 请选择与原安装方式一致的格式。仅下载，不自动安装。`
    const actions = document.createElement('div')
    actions.className = 'modal-actions'
    const finish = (url: string | null) => {
      back.remove()
      dispose()
      resolve(url)
    }
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    cancel.onclick = () => finish(null)
    actions.append(cancel)
    for (const { format, url } of packages) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = format
      button.onclick = () => finish(url)
      actions.append(button)
    }
    box.append(text, actions)
    back.append(box)
    document.body.append(back)
    const dispose = openModal(box, () => finish(null), cancel)
  })
}
