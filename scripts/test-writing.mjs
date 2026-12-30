import { requireWindowOptIn, singleLaunch } from './native-test-guard.mjs'
// macOS 原生 WebKit 回归。仅在本次临时开发服务器中注入用例，不向生产窗口挂测试接口。
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

requireWindowOptIn()
const launch = singleLaunch(spawn)
if (process.platform !== 'darwin') throw Error('本测试使用 macOS 的 Tauri WebKit 窗口')
// 可选的原生输入法验收。仅在隔离的测试文档内观察可信事件。
const assist = process.argv.includes('--assisted-ime')
const manualIme = assist || process.argv.includes('--manual-ime')
const experience = process.argv.find(arg => arg.startsWith('--experience='))?.split('=')[1]?.split(',')
const home = realpathSync(mkdtempSync(join(tmpdir(), 'mo-writing-')))
const doc = join(home, 'native.md')
const big = join(home, 'paged.md')
const middle = '天光刚亮，沿河的石阶还湿着。'.repeat(18)
const pagedSource = '春😀江\n\n' + Array.from({length:12000}, (_,i) => '第'+i+'段 '+middle+'\n\n').join('') + '末段😀完'
if (!manualIme && !experience) writeFileSync(big, pagedSource)
writeFileSync(doc, manualIme ? '春江潮水。' : '# 临时文档\n\n原生编辑回归。')
let server, child, timeout
try {
  // 单独的应用标识防止单实例插件把临时文档转发到用户正在写作的窗口。
  // 测试窗口切到后台时也需要 WKWebView 执行布局与计时，生产窗口不受影响。
  const main = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).app.windows[0]
  const config = { identifier: 'com.markeditor.writingtest', app: { windows: [
    { ...main, backgroundThrottling: 'disabled', focus: false, alwaysOnTop: false,
      ...(manualIme ? { title:'墨 · 中文输入验证', width:940, height:560, center:true } : {}) },
  ] } }
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'Mo'], {
    stdio: 'inherit',
    env: { ...process.env, TAURI_CONFIG: JSON.stringify(config) },
  })
  const { promise: result, resolve, reject } = Promise.withResolvers()
  timeout = setTimeout(() => reject(Error('原生编辑回归超时')), manualIme ? (process.argv.includes('--repeat-ime') ? 1800000 : 300000) : 125000)
  server = await createServer({
    server: { host: 'localhost', port: 1420, strictPort: true, hmr: false },
    plugins: [
      {
        name: 'native-writing',
        enforce: 'pre',
        transform(code, id) {
          if (experience && id.endsWith('/web/src/main.ts'))
            return code + `\nimport('/test/native-experience.js').then(m => m.runExperience(${JSON.stringify(doc)}, ${JSON.stringify(experience)}))`
          if (manualIme && id.endsWith('/web/src/main.ts'))
            return code + `\nimport('/test/native-ime.js').then(m => m.checkIme(${JSON.stringify(doc)}, ${process.argv.includes('--repeat-ime') ? 3 : 1}, ${assist}))`
          if (id.endsWith('/web/src/main.ts'))
            return code + `\nimport('/test/native-writing.js').then(m => m.runWritingTests(${JSON.stringify(doc)}, ${JSON.stringify(big)}))`
        },
        configureServer(vite) {
          // 只在隔离验收时改变临时文件内容。模拟外部改写并验证失败后可安全重试。
          if (experience) {
            let previous
            vite.middlewares.use('/writing-disk-conflict', (req, res) => {
              if (req.method !== 'POST' || req.headers['x-mo-test'] !== 'conflict') {
                res.writeHead(403).end()
                return
              }
              if (previous) {
                writeFileSync(doc, previous)
                previous = undefined
              } else {
                previous = readFileSync(doc)
                writeFileSync(doc, '外部临时改写')
              }
              res.end('ok')
            })
          }
          vite.middlewares.use('/writing-progress', (req,res) => {
            req.on('data',chunk=>console.log('Progress',chunk.toString().slice(0,250)))
            res.end()
          })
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
  child = launch('src-tauri/target/debug/Mo', [doc], {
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
  if (experience) {
    if (!log.includes('PASS ') || log.includes('FAIL ')) throw Error('编辑体验回归未通过')
  } else if (manualIme) {
    if (log !== 'PASS native IME commit, undo, redo, cancel') throw Error('输入法验收未通过')
  } else if (
    !log.includes('PASS save close reopen') ||
    log.includes('FAIL') ||
    readFileSync(doc, 'utf8') !== expected() ||
    readFileSync(big, 'utf8') !== pagedSource.replace('春😀江','春😀雨后江').replace('末段😀完','末段😀终完')
  ) {
    throw Error('编辑器回归未通过')
  }
} finally {
  clearTimeout(timeout)
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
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
