import { inflateSource } from './source-inflate'

// 只在一小段连续切换中复用解压上下文；输出交给主线程后不在这里留副本。
const channel = self as unknown as { postMessage(data: unknown, transfer: Transferable[]): void }
self.onmessage = async ({data}: MessageEvent<ArrayBuffer>) => {
  try {
    const bytes = await inflateSource(data)
    channel.postMessage({bytes}, [bytes])
  } catch (error) {
    channel.postMessage({error: String(error)}, [])
  }
}
