// macOS 原生 WebKit 回归。仅在本次临时开发服务器中注入用例，不向生产窗口挂测试接口。
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

if (process.platform !== 'darwin') throw Error('本测试使用 macOS 的 Tauri WebKit 窗口')
const home = realpathSync(mkdtempSync(join(tmpdir(), 'mo-writing-')))
const doc = join(home, 'native.md')
writeFileSync(doc, '# 临时文档\n\n原生编辑回归。')
let server, child, timeout
try {
  // 单独的应用标识防止单实例插件把临时文档转发到用户正在写作的窗口。
  const config = { identifier: 'com.markeditor.writingtest' }
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'Mo'], {
    stdio: 'inherit',
    env: { ...process.env, TAURI_CONFIG: JSON.stringify(config) },
  })
  const { promise: result, resolve, reject } = Promise.withResolvers()
  timeout = setTimeout(() => reject(Error('原生编辑回归超时')), 90000)
  server = await createServer({
    server: { host: 'localhost', port: 1420, strictPort: true, hmr: false },
    plugins: [
      {
        name: 'native-writing',
        enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/web/src/main.ts'))
            return code + `\nimport('/test/native-writing.js').then(m => m.runWritingTests(${JSON.stringify(doc)}))`
        },
        configureServer(vite) {
          vite.middlewares.use('/writing-result', (req, res) => {
            let body = ''
            req.on('data', (data) => {
              body += data
            })
            req.on('end', () => {
              res.end('ok')
              resolve(body)
            })
          })
        },
      },
    ],
  })
  await server.listen()
  child = spawn('src-tauri/target/debug/Mo', [doc], {
    env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home },
    stdio: 'inherit',
  })
  const log = await Promise.race([
    result,
    new Promise((_, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => reject(Error('测试窗口提前退出 ' + code)))
    }),
  ])
  console.log(log)
  if (
    !log.includes('PASS save close reopen') ||
    log.includes('FAIL') ||
    readFileSync(doc, 'utf8') !== expected()
  ) {
    throw Error('编辑器回归未通过')
  }
} finally {
  clearTimeout(timeout)
  if (child?.pid && child.exitCode === null) {
    const exit = new Promise((resolve) => child.once('exit', resolve))
    child.kill()
    await exit
  }
  if (server?.close) await server.close()
  rmSync(home, { recursive: true, force: true })
}

function expected() {
  return '中文ABC,测试中文\n\n第二段文本\n\n```js\n中文A,中文\n```\n\n[中文ABC](https://demo.test)\n\n最后段'
}
