import { lazyPanel } from '../ui/lazy-panel'
import { createUploadPanel } from '../ui'
import { UploadQueue } from '../s3'
import { configState } from '../settings/preferences'

// --- M6.5 设置 ----------------------------------------------------------

export const uploadPanel = lazyPanel(() => createUploadPanel((id) => void uploadQueue().retry(id)))

/** 上传队列（配置变了就换一个，保证串行上传的是同一批）。 */
let uploadQ: UploadQueue | null = null
let uploadQCfg = ''
export function uploadQueue(): UploadQueue {
  const key = JSON.stringify(configState.settings.s3)
  if (!uploadQ || uploadQCfg !== key) {
    uploadQ = new UploadQueue(configState.settings.s3, (tasks) => uploadPanel.get().setTasks(tasks))
    uploadQCfg = key
  }
  return uploadQ
}
