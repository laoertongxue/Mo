import { gotoTab, rememberRecent } from './actions'
import type { DocMeta, Tab } from '../app/types'
import { invoke } from '@tauri-apps/api/core'
import { tabs, docState } from './session'
import { readingForPath, readingDefaults } from '../settings/reading'
import { maybeOfferDraft } from './drafts'
import { beginEmptyEdit } from '../editor/typing'
import { welcomeState, updateWelcome } from '../app/welcome'
import { offerAutosaveOnce } from '../app/updates'

/** 打开一个文件到新标签页（或替换当前标签页）。同一规范路径复用已有标签。 */
export async function openDoc(path: string, newTab: boolean): Promise<DocMeta> {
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
  const id = newTab ? `t${++docState.tabSeq}` : docState.curId || `t${++docState.tabSeq}`
  let meta: DocMeta
  try {
    meta = await invoke<DocMeta>('open_document', { tab: id, path: key })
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
    meta = await invoke<DocMeta>('open_document', { tab: id, path: key })
  }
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
  const exist = tabs.findIndex((x) => x.id === id)
  if (exist >= 0) tabs[exist] = t
  else tabs.push(t)
  await gotoTab(id)
  rememberRecent(t.path)
  void maybeOfferDraft(t)
  return meta
}

/** 新建一个空文档（新标签页）。 */
export async function newDoc(forceHideWelcome = true): Promise<DocMeta> {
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
  return meta
}
