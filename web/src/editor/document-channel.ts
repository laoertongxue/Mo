import { decodeOpenMeta, type OpenMeta } from '../documents/open-meta.ts'
import type { EditOut } from '../app/types'
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core'

// 这些命令只操作 Rust 里已打开的文稿。路径授权、保存与系统操作始终经过 Tauri。
const local = new Set(['get_viewport', 'get_block_source', 'source_page', 'source_slice',
  'source_edit', 'edit', 'undo', 'redo'])
type Post = (message: [string, string]) => Promise<string>
type Native = { webkit?: { messageHandlers?: { moDocument?: { postMessage: Post } } } }

export class DocumentChannel {
  private send?: (payload: string) => Promise<string>
  private fallback: typeof tauriInvoke

  constructor(fallback: typeof tauriInvoke) {
    this.fallback = fallback
  }

  async connect(host: Native) {
    if (this.send || !host.webkit?.messageHandlers) return
    try {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,'0')).join('')
      if (!await this.fallback<boolean>('connect_document_channel', { key })) return
      const handler = host.webkit.messageHandlers.moDocument
      if (!handler) return
      const send = (payload: string) => handler.postMessage([key,payload])
      if (await send('{"op":"ping"}') === 'ok') this.send = send
    } catch {
      // 启动握手没有写入内容。旧版 WebKit、浏览器及测试宿主沿用原命令。
    }
  }

  async invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
    if (!this.send || !local.has(command) || options || !args || Array.isArray(args) ||
        args instanceof ArrayBuffer || args instanceof Uint8Array ||
        'moveCaret' in args || 'snapshotSource' in args || 'op' in args ||
        (typeof args.text === 'string' && args.text.length > 98304))
      return this.fallback<T>(command, args, options)
    // 回包丢失也可能已完成写入。这里不能自动换通道重放同一笔编辑。
    const value = await this.send(JSON.stringify({ op: command, ...args }))
    const result = JSON.parse(value)
    if (result?.compact_layout) {
      const out: EditOut = command === 'source_edit' ? result.out : result
      const blocks: OpenMeta['blocks'] = result.compact_layout
      delete result.compact_layout
      out.meta = decodeOpenMeta({blocks, block_count:out.block_count, byte_len:0, path:''}).blocks
    }
    return result as T
  }
}

const channel = new DocumentChannel(tauriInvoke)
export const invoke = channel.invoke.bind(channel)
export const connectDocumentChannel = () => channel.connect(window as Native)
