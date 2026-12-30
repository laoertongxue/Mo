let available: Worker | undefined
let expiry: ReturnType<typeof setTimeout> | undefined

function dropWorker() {
  if (expiry !== undefined) clearTimeout(expiry)
  expiry = undefined
  available?.terminate()
  available = undefined
}

/** 大稿串行读取。短时间切回不同标签时复用解码线程，不留源文件或解压后的缓冲。 */
export async function decodeOffThread(buffer: ArrayBuffer): Promise<string> {
  const worker = available ?? new Worker(new URL('./source-decoder.worker.ts', import.meta.url), { type: 'module' })
  available = undefined
  if (expiry !== undefined) clearTimeout(expiry)
  expiry = undefined
  let reusable = false
  try {
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      worker.onmessage = ({ data }) => data.bytes instanceof ArrayBuffer
        ? resolve(data.bytes) : reject(new Error(data.error || '无法解压文稿'))
      worker.onerror = e => reject(new Error(e.message || '无法启动源码解码器'))
      worker.onmessageerror = () => reject(new Error('无法传递源码'))
      worker.postMessage(buffer, [buffer])
    })
    try {
      const result = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      reusable = true
      return result
    } finally {
      const data = bytes as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }
      if (data.byteLength > 0) data.transfer?.(0)
    }
  } finally {
    worker.onmessage = worker.onmessageerror = worker.onerror = null
    if (reusable && !available) {
      available = worker
      expiry = setTimeout(dropWorker, 2400)
    } else worker.terminate()
  }
}
