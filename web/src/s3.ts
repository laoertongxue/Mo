/**
 * M5.3 S3 上传队列。
 *
 * **本地绝不存 AWS 密钥**：应用只跟一个"预签名服务"打交道——
 * 它给一张临时上传凭证（预签名 URL），应用把图片 PUT 上去。
 * 密钥始终留在服务端。
 *
 * 流程：
 *   1. POST {endpoint}  {bucket, region, key, content_type, size}
 *      → {upload_url, public_url}
 *   2. PUT 图片字节到 upload_url（带 Content-Type）
 *   3. markdown 里写 public_url
 *
 * 队列是**串行**的：一次只传一个（并发上传容易把顺序搞乱，也不好报进度）。
 */

/** S3 配置（与服务端对应；本地不存任何密钥）。 */
export type S3Config = {
  /** 预签名服务地址，如 "https://api.example.com/presign" */
  endpoint: string
  bucket: string
  region: string
  /** 上传后公开访问 URL 的前缀，如 "https://cdn.example.com" */
  public_base: string
}

/** 队列里的一项。 */
export type UploadTask = {
  id: string
  name: string
  bytes: number
  state: 'queued' | 'signing' | 'uploading' | 'done' | 'error'
  progress: number
  error?: string
  publicUrl?: string
}

/** 预签名服务的返回值（字段名容错：snake_case / camelCase 都认）。 */
type PresignReply = {
  upload_url?: string
  uploadUrl?: string
  public_url?: string
  publicUrl?: string
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export class UploadQueue {
  private cfg: S3Config
  private onChange: (tasks: UploadTask[]) => void
  private tasks: UploadTask[] = []
  /** 字节不放进 task（快照要给 UI 看），单独存。 */
  private payloads = new Map<string, { bytes: Uint8Array; contentType: string }>()
  private running = false
  private fetchImpl: FetchLike
  /** 每个任务在自己的 run 结束时才结算，不跟着某一次 pump 的返回走。 */
  private waiters = new Map<string, { resolve: (url: string) => void; reject: (err: Error) => void }>()

  constructor(
    cfg: S3Config,
    onChange: (tasks: UploadTask[]) => void,
    fetchImpl?: FetchLike,
  ) {
    this.cfg = cfg
    this.onChange = onChange
    this.fetchImpl = fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  }

  /** 当前队列（副本）。 */
  snapshot(): UploadTask[] {
    return this.tasks.map((t) => ({ ...t }))
  }

  /** 排队一张图，返回**公开访问 URL**。 */
  enqueue(name: string, bytes: Uint8Array, contentType: string): Promise<string> {
    const task: UploadTask = {
      id: `u${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      name,
      bytes: bytes.byteLength,
      state: 'queued',
      progress: 0,
    }
    this.tasks.push(task)
    this.payloads.set(task.id, { bytes, contentType })
    this.emit()
    const pending = new Promise<string>((resolve, reject) => {
      this.waiters.set(task.id, { resolve, reject })
    })
    void this.pump()
    return pending
  }

  /** 重新排队失败项（字节保留）；成功项已移出队列。 */
  retry(id: string): Promise<string> {
    const task = this.tasks.find((t) => t.id === id && t.state === 'error')
    if (!task) return Promise.reject(new Error('这个上传任务不能重试'))
    task.state = 'queued'
    task.progress = 0
    delete task.error
    this.emit()
    const pending = new Promise<string>((resolve, reject) => {
      this.waiters.set(task.id, { resolve, reject })
    })
    void this.pump()
    return pending
  }

  /** 依次把队列里的任务传完。 */
  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const task = this.tasks.find((t) => t.state === 'queued')
        if (!task) break
        await this.run(task)
      }
    } finally {
      this.running = false
      // 循环决定退出的同一瞬间又有人入队时，这一轮已经看不到它。再踢一次。
      if (this.tasks.some((t) => t.state === 'queued')) void this.pump()
    }
  }

  private async run(task: UploadTask): Promise<void> {
    const payload = this.payloads.get(task.id)
    try {
      if (!payload) throw new Error('上传内容丢了')
      const { endpoint, bucket, region, publicBase } = validateConfig(this.cfg)
      task.state = 'signing'
      task.progress = 0.1
      this.emit()
      const key = `${Date.now()}-${task.name}`
      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          bucket,
          region,
          key,
          content_type: payload.contentType,
          size: task.bytes,
        }),
      })
      if (!res.ok) throw new Error(`预签名失败：HTTP ${res.status}`)
      const { uploadUrl, publicUrl } = await readPresign(res, publicBase, key)

      task.state = 'uploading'
      task.progress = 0.5
      this.emit()
      const put = await this.fetchImpl(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': payload.contentType },
        body: payload.bytes as unknown as string,
      })
      if (!put.ok) throw new Error(`上传失败：HTTP ${put.status}`)
      task.state = 'done'
      task.progress = 1
      task.publicUrl = publicUrl
      this.payloads.delete(task.id)
      this.settle(task.id, null, task.publicUrl)
      // 成功项移出队列：全部成功后上传面板自动收起；失败项留着可重试。
      this.tasks = this.tasks.filter((t) => t.id !== task.id)
      this.emit()
    } catch (e) {
      task.state = 'error'
      task.error = String(e)
      this.emit()
      this.settle(task.id, e instanceof Error ? e : new Error(String(e)))
    }
  }

  private settle(id: string, err: Error | null, url?: string): void {
    const waiter = this.waiters.get(id)
    this.waiters.delete(id)
    if (!waiter) return
    if (err || !url) waiter.reject(err ?? new Error('上传失败'))
    else waiter.resolve(url)
  }

  private emit(): void {
    this.onChange(this.snapshot())
  }
}

function assertHttps(url: string, label: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${label} 不是合法地址`)
  }
  if (parsed.protocol !== 'https:') throw new Error(`${label} 必须是 https`)
}

function validateConfig(cfg: S3Config) {
  const endpoint = cfg.endpoint.trim()
  const bucket = cfg.bucket.trim()
  const region = cfg.region.trim()
  const publicBase = cfg.public_base.trim()
  if (!endpoint) throw new Error('请先填写预签名服务地址')
  if (!bucket) throw new Error('请先填写 bucket')
  if (!region) throw new Error('请先填写 region')
  assertHttps(endpoint, '预签名服务')
  if (publicBase) assertHttps(publicBase, '公开访问 URL 前缀')

  return { endpoint, bucket, region, publicBase }
}

// 探测与实际上传共用校验，写入对象之前必须能生成可用的公开链接。
async function readPresign(res: { json(): Promise<unknown> }, publicBase: string, key: string) {
  let reply: PresignReply
  try {
    reply = (await res.json()) as PresignReply
  } catch {
    throw new Error('预签名服务没有返回 JSON')
  }
  const uploadUrl = reply?.upload_url ?? reply?.uploadUrl
  if (typeof uploadUrl !== 'string' || !uploadUrl) throw new Error('预签名服务没返回 upload_url')
  assertHttps(uploadUrl, '上传地址')
  let publicUrl = reply.public_url ?? reply.publicUrl
  if (!publicUrl && publicBase) {
    publicUrl = publicBase.replace(/\/+$/, '') + '/' + encodeURIComponent(key)
  }
  if (typeof publicUrl !== 'string' || !publicUrl) {
    throw new Error('缺少公开链接，请填写公开访问 URL 前缀或让预签名服务返回 public_url')
  }
  assertHttps(publicUrl, '公开链接')
  return { uploadUrl, publicUrl }
}

/**
 * 设置页的“测试连接”：只验证配置能否拿到预签名地址，不把文件 PUT 上去，
 * 所以不会在 bucket 里留测试垃圾。CORS / 网络错误会明确报出来。
 */
export async function testS3Config(cfg: S3Config): Promise<string> {
  const { endpoint, bucket, region, publicBase } = validateConfig(cfg)
  const key = `.markeditor-probe-${Date.now()}.png`
  let res: Response
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        bucket,
        region,
        key,
        content_type: 'image/png',
        size: 1,
      }),
    })
  } catch {
    throw new Error('预签名服务不可达（网络错误或 CORS 限制）')
  }
  if (!res.ok) throw new Error(`预签名服务返回 HTTP ${res.status}`)
  await readPresign(res, publicBase, key)
  return `预签名服务正常 · ${new URL(endpoint).host}`
}

const TEST_CFG: S3Config = {
  endpoint: 'https://api.example/presign',
  bucket: 'b',
  region: 'r',
  public_base: 'https://cdn.example',
}

/** 自检走生产队列：第二张不能在自己完成前被报失败，非 https 地址要被拒绝。 */
export async function runS3SelfTest(): Promise<string> {
  const out: string[] = []
  let releaseFirst: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let posts = 0
  const calls: string[] = []
  const fake: FetchLike = async (input, init) => {
    calls.push(`${init?.method ?? 'GET'} ${input}`)
    if ((init?.method ?? 'GET') === 'POST') {
      posts++
      if (posts === 1) await gate
      return {
        ok: true,
        status: 200,
        json: async () => ({
          upload_url: 'https://s3.example/put?sig=x',
          public_url: 'https://cdn.example/a.png',
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  const queue = new UploadQueue(TEST_CFG, () => {}, fake)
  const first = queue.enqueue('a.png', new Uint8Array([1]), 'image/png')
  const second = queue.enqueue('b.png', new Uint8Array([2]), 'image/png')
  let early = false
  void second.then(
    () => {
      early = true
    },
    () => {
      early = true
    },
  )
  await new Promise((resolve) => setTimeout(resolve, 30))
  const held = !early
  releaseFirst()
  try {
    const [a, b] = await Promise.all([first, second])
    const puts = calls.filter((c) => c.startsWith('PUT')).length
    const ok = held && a === 'https://cdn.example/a.png' && b === a && puts === 2
    out.push(`${ok ? 'PASS' : 'FAIL'} 两张图都等自己传完（提前结束=${!held}，PUT ${puts}）`)
  } catch (e) {
    out.push(`FAIL 上传队列出错：${String(e)}`)
  }

  const httpUrl: FetchLike = async (_input, init) => {
    if ((init?.method ?? 'GET') === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ upload_url: 'http://127.0.0.1/put', public_url: 'http://127.0.0.1/a.png' }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    await new UploadQueue(TEST_CFG, () => {}, httpUrl).enqueue('c.png', new Uint8Array([1]), 'image/png')
    out.push('FAIL 非 https 的上传地址应当被拒绝')
  } catch {
    out.push('PASS 拒绝非 https 的上传地址')
  }

  let called = false
  const httpEndpoint: FetchLike = async () => {
    called = true
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    await new UploadQueue(
      { ...TEST_CFG, endpoint: 'http://127.0.0.1/presign' },
      () => {},
      httpEndpoint,
    ).enqueue('d.png', new Uint8Array([1]), 'image/png')
    out.push('FAIL 非 https 的预签名服务应当被拒绝')
  } catch {
    out.push(`${called ? 'FAIL' : 'PASS'} 拒绝非 https 的预签名服务`)
  }

  const pass = out.filter((s) => s.startsWith('PASS')).length
  return `S3 自检 ${pass}/${out.length} 通过｜${out.join('；')}`
}
