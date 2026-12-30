import { decodeOpenMeta, type OpenMeta } from './open-meta'
import { gotoTab, rememberRecent } from './actions'
import type { DocMeta, Tab } from '../app/types'
import { invoke } from '@tauri-apps/api/core'
import { pickReusableUntitledTab } from '../draft-key'
import { editTail } from '../editor/session'
import { tabs, docState, cur } from './session'
import { readingForPath, readingDefaults } from '../settings/reading'
import { readPosition } from './position'
import { maybeOfferDraft } from './drafts'
import { beginEmptyEdit } from '../editor/typing'
import { welcomeState, updateWelcome } from '../app/welcome'
import { offerAutosaveOnce } from '../app/updates'

// 大文件在后台建立索引，按请求顺序创建标签。前一份打开失败不阻塞后续请求。
let openTail = Promise.resolve()

export function openDoc(path: string, newTab: boolean): Promise<DocMeta> {
  const task = openTail.then(() => openInOrder(path, newTab))
  openTail = task.then(() => undefined, () => undefined)
  return task
}

/** 打开一个文件到新标签页（或替换当前标签页）。同一规范路径复用已有标签。 */
async function openInOrder(path: string, newTab: boolean): Promise<DocMeta> {
  const key = await invoke<string>('canonical_path', { path })
  const opened = tabs.find((t) => t.path === key)
  if (opened) {
    await gotoTab(opened.id)
    return {
      path: key,
      byte_len: 0,
      block_count: opened.blocks.length,
      blocks: opened.blocks,
    }
  }
  // 先打开新会话，成功后才移除首页的占位稿。用户主动新建的标签不参与复用。
  const placeholder = newTab && tabs.length === 1 && !welcomeState.welcomeDismissed
    ? pickReusableUntitledTab(tabs) : undefined
  const id = newTab ? `t${++docState.tabSeq}` : docState.curId || `t${++docState.tabSeq}`
  const command = tabs.length ? 'open_document_background' : 'open_document'
  let meta: DocMeta
  try {
    meta = decodeOpenMeta(await invoke<OpenMeta>(command, { tab: id, path: key }))
  } catch (e) {
    const already = /already-open:(\S+)/.exec(String(e))
    if (!already) throw e
    const existing = tabs.find((x) => x.id === already[1])
    if (existing) {
      await gotoTab(existing.id)
      return {
        path: key,
        byte_len: 0,
        block_count: existing.blocks.length,
        blocks: existing.blocks,
      }
    }
    // Rust 侧还有一个这个文件的会话，但前端已经没有那个标签了 —— 典型场景：
    // 页面刷新 / 开发时热重载后 Rust 进程还在。旧会话先关掉，再用新标签重新打开
    // （不关的话 `open_document` 永远返回 already-open，页面停在一个 0 块的假标签上）。
    await invoke('close_document', { tab: already[1] })
    meta = decodeOpenMeta(await invoke<OpenMeta>(command, { tab: id, path: key }))
  }
  if (!tabs.length) performance.mark('mo-index-ready')
  const t: Tab = {
    id,
    path: meta.path || key,
    dirty: false,
    blocks: meta.blocks,
    activeBlock: -1,
    activeRaw: '',
    activeNorm: '',
    caretRaw: 0,
    titleBase: `墨 · ${meta.block_count}块`,
    rev: 0,
    fullRaw: '',
    whole: false,
    u16: { from: 0, bias: 0 },
    savedAt: Date.now(),
    byteLen: meta.byte_len,
    reading: readingForPath(meta.path || key),
  }
  t.position = readPosition(t)
  const exist = tabs.findIndex((x) => x.id === id)
  if (exist >= 0) tabs[exist] = t
  else tabs.push(t)
  if (placeholder && cur() === placeholder && !welcomeState.welcomeDismissed &&
      !editTail.has(placeholder.id) && pickReusableUntitledTab([placeholder]) === placeholder) {
    tabs.splice(tabs.indexOf(placeholder), 1)
    void invoke('close_document', { tab: placeholder.id }).catch(console.warn)
  }
  await gotoTab(id)
  rememberRecent(t.path)
  await maybeOfferDraft(t)
  return meta
}

/** 新建一个空文档（新标签页）。 */
export async function newDoc(forceHideWelcome = true): Promise<DocMeta> {
  return (await createEmptyTab(forceHideWelcome)).meta
}

// 恢复时必须拿到刚创建的标签，不能在 await 后猜测当前标签。
export async function createEmptyTab(forceHideWelcome = true): Promise<{ tab: Tab; meta: DocMeta }> {
  const id = `t${++docState.tabSeq}`
  const meta = await invoke<DocMeta>('new_document', { tab: id })
  const t: Tab = {
    id,
    path: '',
    dirty: false,
    blocks: meta.blocks,
    activeBlock: -1,
    activeRaw: '',
    activeNorm: '',
    caretRaw: 0,
    titleBase: '墨 · 空文档',
    rev: 0,
    fullRaw: '',
    whole: false,
    u16: { from: 0, bias: 0 },
    savedAt: 0,
    byteLen: 0,
    reading: readingDefaults(),
  }
  tabs.push(t)
  await gotoTab(id)
  beginEmptyEdit()
  if (welcomeState.shellReady && forceHideWelcome) updateWelcome(true)
  offerAutosaveOnce()
  return { tab: t, meta }
}
