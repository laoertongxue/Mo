/** Rust 输出一个 gzip 成员。按尾部 ISIZE 分配一次，不保留 Blob、Response 和整份解压副本。 */
export async function inflateSource(gzip: ArrayBuffer): Promise<ArrayBuffer> {
  if (gzip.byteLength < 18) throw new Error('源码压缩包不完整')
  const expected = new DataView(gzip).getUint32(gzip.byteLength - 4, true)
  // 只对常规大小预分配。更大的结果由流按实际解压量扩展，不信任超大的尾部声明。
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(new Uint8Array(gzip))
      controller.close()
    },
  }).pipeThrough(new DecompressionStream('gzip'))
  if (expected > 64 * 1024 * 1024) return new Response(input).arrayBuffer()
  const bytes = new Uint8Array(expected)
  const reader = input.getReader()
  let used = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      if (value.byteLength > expected - used) {
        await reader.cancel()
        throw new Error('源码解压长度超出预期')
      }
      bytes.set(value, used)
      used += value.byteLength
    }
    if (used !== expected) throw new Error('文稿长度不一致')
    return bytes.buffer
  } finally {
    reader.releaseLock()
  }
}
