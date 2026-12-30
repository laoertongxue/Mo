import { requireWindowOptIn, singleLaunch } from './native-test-guard.mjs'
// 原生 Markdown 往返验收，只打开新建的临时文稿。测试代码不进入生产窗口。
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { cases } from '../web/test/markdown-fixtures.mjs'

requireWindowOptIn()
const launch = singleLaunch(spawn)
if (process.platform !== 'darwin') throw Error('本测试需要 macOS WebKit')
const source = Object.values(cases).join('\n\n')
const samples = [
  ['LF', source],
  ['CRLF', source.replaceAll('\n', '\r\n') + '\r\n'],
  ['BOM', '\ufeff' + source + '  \n'],
  ['mixed', '\n\n' + source.replace('起始', '起始\r\n') + '\n\n'],
  ['empty', ''],
  ['blank', '   \r\n\r\n'],
  ['zero-width', '标题\n===\n\n\u200b\n\n尾巴'],
  ['open-fence', '~~~js\nlet a = 2\n\n**不是粗体**'],
]
const home = realpathSync(mkdtempSync(join(tmpdir(), 'mo-md-')))
let server, active
let count = 0
async function session() {
  const files = [['组合编辑', source], ...samples].map(([id, expected]) => {
    const dir = join(home, id)
    mkdirSync(dir, { recursive: true })
    const doc = join(dir, '测试.md')
    writeFileSync(doc, expected)
    return { id, doc, expected }
  })
  const doc = files[0].doc
  const { promise, resolve, reject } = Promise.withResolvers()
  active = { files, resolve, reject }
  const env = {
    ...process.env,
    HOME: dir,
    CFFIXED_USER_HOME: dir,
    XDG_CONFIG_HOME: dir,
    XDG_DATA_HOME: dir,
    TMPDIR: dir,
  }
  const child = launch('src-tauri/target/debug/Mo', [doc], { env, stdio: 'inherit' })
  const exit = once(child, 'exit')
  const timeout = setTimeout(() => reject(Error('Markdown 单窗口回归超时')), 240000)
  try {
    const r = await Promise.race([
      promise,
      exit.then(() => {
        throw Error('测试窗口提前退出')
      }),
    ])
    if (r.error) throw Error(r.error)
    const failed = r.tests.filter((x) => !x.ok)
    if (failed.length || !r.tests.length) throw Error(JSON.stringify(failed))
    for (const file of files) if (!readFileSync(file.doc).equals(Buffer.from(file.expected))) throw Error(file.id + ' 保存文件字节变化')
    count += r.tests.length
    console.log('PASS', '单窗口保存及重开', r.tests.length, '字节比对一致')
  } finally {
    clearTimeout(timeout)
    active = null
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill()
      await exit
    }
  }
}
try {
  const config = { identifier: 'com.markeditor.markdownqa' }
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'Mo'], {
    env: { ...process.env, TAURI_CONFIG: JSON.stringify(config) },
    stdio: 'inherit',
  })
  server = await createServer({
    server: { host: 'localhost', port: 1420, strictPort: true, hmr: false },
    plugins: [
      {
        name: 'markdown-check',
        enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/web/src/main.ts'))
            return code + "\nimport('/test/native-markdown.js').then(m=>m.run())"
        },
        configureServer(vite) {
          vite.middlewares.use('/qa-data', (_, res) => res.end(JSON.stringify(active)))
          vite.middlewares.use('/qa-done', (req, res) => {
            const current = active
            let b = ''
            req.setEncoding('utf8')
            req.on('data', (s) => (b += s))
            req.on('end', () => {
              res.end('ok')
              try {
                current?.resolve(JSON.parse(b))
              } catch (e) {
                current?.reject(e)
              }
            })
          })
        },
      },
    ],
  })
  await server.listen()
  await session()
  console.log('PASS', count, 'Markdown checks')
} finally {
  await server?.close()
  rmSync(home, { recursive: true, force: true })
}
