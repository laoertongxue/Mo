import { saveTab } from '../documents/actions'
import { blobToDataUrl } from '../export-html'
import { selection, editorState, enqueueTabEdit } from './session'
import { blockMeta, eolOf } from './block-source'
import { proxy } from './instance'
import { configState } from '../settings/preferences'
import { renderStats, reportFailure } from '../app/status'
import { ensureWikiNotes, invalidateWikiNotes } from './completion'
import { openDoc } from '../documents/open'
import { tid, cur, docState, tabs } from '../documents/session'
import { markImageFail } from './images'
import { imageMime } from './image-controls'
import { scheduleDrawCaret } from './overlay'
import { invoke } from '@tauri-apps/api/core'
import { focusInForeignField, modalLayerOpen, hasEditorSelection } from './focus'
import { readOnly } from './modes'
import { linkSelection } from '../writing'
import { smallSelection } from './selection-tools'
import { replaceEditorText, insertClipboard, pickImage } from './clipboard'
import { replaceSpan } from './replace-selection'
import { uploadQueue } from '../sync/uploads'
import type { SavedImage, EditOut } from '../app/types'
import { applyEdit } from './patch'
import { syncSourceView } from './source'

// --- M5 图片：粘贴 / 拖入 -----------------------------------------------

/**
 * 相对路径的图片按文档所在目录去读。
 * 字节由 Rust 返回，并且必须落在这个目录里。不用 asset 协议：它的范围放开后收不回来。
 */
/** 远程图原样留着。单字母加冒号（`C:`）是盘符，不是 scheme。 */
function remoteImage(src: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(src) || src.startsWith('//')
}

function assetImage(src: string): boolean {
  return /^asset:/i.test(src) || /^https?:\/\/asset\.localhost\b/i.test(src)
}

/**
 * 图片字节缓存（按 标签 + 文档路径 + 图片路径）。
 *
 * 块每次重新挂载都会走 `resolveLocalImages`：不缓存的话，同一张图要被 Rust 读一次、
 * 再序列化成 JSON 数组传过来、再编一次 blob（2 MB 的图 ≈ 7 MB JSON 文本，解析就要几十毫秒）。
 * 缓存后每张图只付一次，块重挂载直接复用字节。
 *
 * 键里带**文档路径**：同一个标签可以换文档（`openDoc(path, false)` 复用当前标签），
 * 只按「标签 + 图片路径」键的话，另一篇文档里同名相对路径的图片会串过来。
 *
 * 缓存的是**字节**不是 blob URL：块卸载时 `virtual.ts` 会 revoke 掉那个 URL，
 * 缓存 URL 的话重新挂载就会拿到一个已失效的地址（图片变裂图）。
 */
// 已挂载图片由各自的 blob URL 持有。辅助缓存按字节和条目同时限量，关闭标签后立即归还。
class ImageCache extends Map<string, Uint8Array<ArrayBuffer>> {
  private used = 0
  override set(key: string, value: Uint8Array<ArrayBuffer>) {
    this.delete(key)
    if (value.byteLength > 32 * 1024 * 1024) return this
    while (this.size && (this.used + value.byteLength > 32 * 1024 * 1024 || this.size >= 128)) {
      this.delete(this.keys().next().value!)
    }
    this.used += value.byteLength
    return super.set(key, value)
  }
  override delete(key: string) {
    this.used -= super.get(key)?.byteLength ?? 0
    return super.delete(key)
  }
}
const imgBytes = new ImageCache()

export async function openWikilink(title: string): Promise<void> {
  const q = title.trim()
  if (!q) return
  const root = configState.settings.notes_root
  if (!root) {
    renderStats('还没有笔记库。选择一个文件夹后，才能打开双链。')
    return
  }
  const retry = {
    label: '重试',
    run: () => {
      if (root !== configState.settings.notes_root) return
      invalidateWikiNotes(root)
      return openWikilink(q)
    },
  }
  let notes
  try {
    notes = await ensureWikiNotes(true)
  } catch {
    if (root === configState.settings.notes_root) reportFailure('无法读取笔记库，请检查文件夹权限', retry)
    return
  }
  if (root !== configState.settings.notes_root) return
  const lower = q.toLowerCase()
  const titles = notes.filter(n => n.title.trim().toLowerCase() === lower)
  const hits = titles.length ? titles : notes.filter(n =>
    (n.path.split(/[\\/]/).pop() || '').replace(/\.md$/i, '').toLowerCase() === lower)
  if (hits.length > 1) {
    reportFailure(`有多篇同名笔记「${q}」，请在笔记库中选择`)
    return
  }
  const hit = hits[0]
  if (!hit?.path) {
    reportFailure(`未找到笔记「${q}」，请检查双链标题`, retry)
    return
  }
  try {
    await openDoc(hit.path, true)
  } catch {
    if (root === configState.settings.notes_root) reportFailure(`无法打开「${q}」，请检查文件是否可用`, retry)
  }
}

export type ImagePair = [Blob, Blob]
export async function resolveLocalImages(el: HTMLElement, index?: number, compare?: (pair: ImagePair) => void): Promise<void> {
  const imgs = el.querySelectorAll<HTMLImageElement>('img[src]')
  if (imgs.length === 0) return
  const tab = tid()
  const docPath = cur()?.path ?? ''
  for (const img of imgs) {
    img.removeAttribute('srcset')
    const src = img.getAttribute('src') ?? ''
    if (!src) continue
    // 同一节点可能再次增强。保留原相对路径和正在解码的 URL。
    if (img.dataset.blob === src && img.dataset.rel) continue
    img.dataset.rel = src
    // 缓存命中和 data: 图可能早于挂载增强完成。首测时只有一行字，
    // 尺寸就绪后必须重排下一块。异步完成时按当前索引定位，不能使用旧页坐标。
    const measure = () => {
      if (index === undefined || !el.isConnected || tab !== docState.curId) return
      const live = Number((img.closest('.blk') as HTMLElement | null)?.dataset.index ?? el.dataset.index)
      if (!Number.isFinite(live) || editorState.v.nodeAt(live) !== el) return
      editorState.v.remeasure(live)
      if (editorState.atDocumentEnd || editorState.activeBlock >= live) scheduleDrawCaret()
    }
    const fail = (reason?: unknown) => {
      if (!el.contains(img)) return
      markImageFail(img, typeof reason === 'string' ? reason : undefined)
      measure()
    }
    if (assetImage(src)) {
      fail()
      continue
    }
    if (remoteImage(src)) {
      if (img.complete) {
        if (img.naturalWidth) measure()
        else fail()
      } else {
        img.addEventListener('load', measure, { once: true })
        img.addEventListener('error', fail, { once: true })
      }
      continue
    }
    img.removeAttribute('src')
    const current = () => tab === docState.curId && docPath === (cur()?.path ?? '') &&
      img.isConnected && el.contains(img) && img.dataset.rel === src
    if (!current()) continue
    try {
      const key = `${tab}\u0000${docPath}\u0000${src}`
      const exporting = el.classList.contains('md-export-stage')
      const cached = imgBytes.get(key)
      let bytes = exporting ? undefined : cached
      if (!bytes) {
        const raw = await invoke<ArrayBuffer | number[]>('read_doc_image', { tab, src })
        // Rust 回的是原始字节 → ArrayBuffer；数字数组是旧路径的兜底（慢但能用）。
        // 两种都不是 → 直接报错，别悄悄画一张空图。
        if (!(raw instanceof ArrayBuffer) && !Array.isArray(raw)) {
          throw new Error(`图片没有拿到字节：${typeof raw}`)
        }
        bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw)
        if (!current()) continue
        if (cached && (cached.length !== bytes.length || bytes.some((value, i) => cached[i] !== value))) {
          const format = /\.(png|jpe?g|webp|gif|avif)$/i.exec(src)?.[1]?.toLowerCase()
          if (compare && format && cached.byteLength + bytes.byteLength <= 32 * 1024 * 1024) {
            const type = 'image/' + (format === 'jpg' ? 'jpeg' : format)
            compare([new Blob([cached], { type }), new Blob([bytes], { type })])
          }
          throw new Error('图片与编辑器中的预览不同，请重新打开文稿核对')
        }
        if (!exporting) imgBytes.set(key, bytes)
      }
      if (!current() || img.hasAttribute('src')) continue
      // 发布包的 CSP 不允许 fetch(blob:)，导出时直接嵌入已读到的本地图片。
      const ext = src.split('.').pop()?.toLowerCase() ?? ''
      const mime: Record<string, string> = {
        jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', avif: 'avif',
        bmp: 'bmp', svg: 'svg+xml', tif: 'tiff', tiff: 'tiff', ico: 'x-icon',
      }
      // WebKit 不会可靠地为无 MIME 的 blob 推断 SVG。
      const blob = new Blob([bytes], { type: 'image/' + (mime[ext] || 'png') })
      if (exporting) {
        img.dataset.fileBytes = String(bytes.byteLength)
        img.src = await blobToDataUrl(blob)
        continue
      }
      const url = URL.createObjectURL(blob)
      img.dataset.blob = url
      const live = () => current() && img.dataset.blob === url && img.getAttribute('src') === url
      const loaded = () => {
        if (live() && img.naturalWidth) measure()
      }
      img.addEventListener('load', loaded, { once: true })
      img.addEventListener('error', () => {
        if (!live()) return
        URL.revokeObjectURL(url)
        delete img.dataset.blob
        fail()
      }, { once: true })
      img.src = url
      // WebKit 可能在 load 后才更新布局。解码结束时用当前块号复测，不阻塞其余挂载。
      void img.decode?.().then(loaded, () => {})
    } catch (e) {
      if (!current()) continue
      if (el.classList.contains('md-export-stage')) {
        let label = src
        try { label = decodeURIComponent(src) } catch { /* 保留原始路径 */ }
        throw new Error('请先检查图片“' + label + '”。' + String(e).replace(/^Error: /, ''))
      }
      fail(String(e).replace(/^Error: /, ''))
      console.warn('读取本地图片失败', src, e)
    }
  }
}

/** 关掉标签时回收它读过的图片字节（内存里那份）。 */
export function dropImgBytes(tab: string): void {
  for (const k of imgBytes.keys()) {
    if (!k.startsWith(`${tab}\u0000`)) continue
    imgBytes.delete(k)
  }
}

/** 等一批图片加载完（不等的话导出的 PNG 里是空白）。 */
export async function waitImages(el: HTMLElement, timeout = 3000): Promise<void> {
  await Promise.all(
    [...el.querySelectorAll('img')].map((im) =>
      im.complete
        ? null
        : new Promise((r) => {
            im.addEventListener('load', () => r(null), { once: true })
            im.addEventListener('error', () => r(null), { once: true })
            setTimeout(() => r(null), timeout)
          }),
    ),
  )
}

/** 粘贴：图片仍存盘；网页 / Word 的 HTML 转成 Markdown 再插入。 */
document.addEventListener('paste', (e) => {
  if (focusInForeignField()) return
  const data = e.clipboardData
  if (!data) return
  if (readOnly || proxy.ime.isComposing || editorState.srcComposing || modalLayerOpen()) return
  const items = data.items
  if (items) {
    for (const it of items) {
      if (!it.type.startsWith('image/')) continue
      const f = it.getAsFile()
      if (!f) continue
      e.preventDefault()
      void insertImage(f)
      return
    }
  }
  if (hasEditorSelection()) {
    const linked = linkSelection(smallSelection() ?? '', data.getData('text/plain'))
    if (linked) {
      e.preventDefault()
      void replaceEditorText(linked)
      return
    }
  }
  const html = data.getData('text/html')
  if (!html) {
    if (selection.spanSel) {
      e.preventDefault()
      void replaceSpan(data.getData('text/plain'))
    }
    return
  }
  e.preventDefault()
  const plain = data.getData('text/plain')
  void insertClipboard(html, plain)
})

/** 拖进来的图片文件 → 存盘 → 插入 markdown。 */
document.addEventListener('drop', (e) => {
  if (e.dataTransfer?.types.includes(imageMime)) return
  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return
  const img = [...files].find((f) => f.type.startsWith('image/'))
  if (!img) return
  e.preventDefault()
  void insertImage(img)
})

/** 存图片 + 在光标处插入 `![name](rel)`。 */
export async function insertImage(file: File, replaceCommand?: (markup: string) => Promise<void>) {
  if (readOnly || modalLayerOpen() || proxy.ime.isComposing || editorState.srcComposing) return
  const origin = cur()
  if (!origin) return
  const { rev, path } = origin
  if (!path && !(configState.settings.s3.endpoint && configState.prefs.autoUpload)) {
    reportFailure('本地图片需要保存位置，请先保存文稿再插入图片。', {
      label: '保存文稿', run: () => { if (cur() === origin) void saveTab(origin) },
    })
    return
  }
  // 首个 await 前捕获目标：读文件/上传/存图期间切标签不能把图片和 Markdown 写到新标签。
  const target = {
    tab: tid(),
    block: editorState.activeBlock,
    caret: editorState.caretRaw,
    whole: editorState.wholeDoc,
  }
  try {
    const buf = new Uint8Array(await file.arrayBuffer())
    const ext = (file.name.split('.').pop() || 'png').toLowerCase()
    const alt = file.name.replace(/\.[^.]+$/, '').replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
    const place = (url: string) => {
      if (origin !== cur() || origin?.rev !== rev || origin?.path !== path) {
        throw new Error('插入期间文稿已变化，未修改正文。请重新定位后插入')
      }
      // 文件夹或文件名包含空格时，保留为一个完整的 Markdown 目标。
      if (/\s/.test(url)) url = '<' + url.replace(/</g, '%3C').replace(/>/g, '%3E') + '>'
      const markup = `![${alt}](${url})`
      return replaceCommand ? replaceCommand(markup) : insertAtCaret(markup, target)
    }
    // 配了 S3 且允许自动上传 → 传上去，markdown 里写公开 URL；
    // 否则存到文档旁边，写相对路径。
    if (configState.settings.s3.endpoint && configState.prefs.autoUpload) {
      const url = await uploadQueue().enqueue(file.name, buf, file.type || 'image/png')
      await place(url)
      renderStats(`图片已上传 · ${url}`)
      return
    }
    const saved = await invoke<SavedImage>('save_image', {
      tab: target.tab,
      bytes: buf,
      ext,
      folder: configState.settings.image_folder || '',
    })
    await place(saved.rel_path)
    renderStats(`图片已保存 · ${saved.abs_path}`)
  } catch (e) {
    reportFailure(`图片插入失败：${String(e).replace(/^Error:\s*/, '')}`, {
      label: '重新选择',
      run: () => pickImage(),
    })
  }
}

/** 在光标处插入一段文本（走同一条 edit 路径）。调用方可显式传入首个 await 前捕获的目标。 */
async function insertAtCaret(
  text: string,
  target: { tab: string; block: number; caret: number; whole: boolean } = {
    tab: tid(),
    block: editorState.activeBlock,
    caret: editorState.caretRaw,
    whole: editorState.wholeDoc,
  },
) {
  const { tab, block, caret, whole } = target
  editorState.lastEdit = enqueueTabEdit(tab, async () => {
    const t = tabs.find((x) => x.id === tab)
    if (block < 0 || whole) {
      const base = t?.fullRaw ?? ''
      const at = Math.max(0, Math.min(caret, t?.wholeExtent ?? base.length))
      const out = await invoke<EditOut>('edit', { tab, start: at, end: at, text })
      if (t && t.wholeExtent === undefined) t.fullRaw = base.slice(0, at) + text + base.slice(at)
      applyEdit(out, false, tab)
      await syncSourceView(tab)
      return
    }
    const meta = blockMeta(tab, block)
    const raw = tab === docState.curId && !whole ? editorState.activeRaw : (t?.activeRaw ?? '')
    const tail = t && block === t.blocks.length ? t.paragraphEnd : undefined
    if (!meta && !tail) return
    const at = tail?.offset ?? meta!.u16_start + caret
    const out = await invoke<EditOut>('edit', {
      tab,
      start: at,
      end: at,
      text: tail ? tail.prefix + text : `\n${text}\n`.replace(/\n/g, eolOf(raw)),
    })
    applyEdit(out, false, tab)
    await syncSourceView(tab)
  })
  await editorState.lastEdit
}
