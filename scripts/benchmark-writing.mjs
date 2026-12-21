import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { once } from 'node:events'

// Run from the project root. Build with a separate app ID to avoid the user's running instance.
if (process.platform !== 'darwin') throw Error('This benchmark requires macOS and WebKit.')
execFileSync('npm', ['run', 'build'], { stdio: ['ignore', 2, 2] })
execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'Mo'], {
  stdio: ['ignore', 2, 2],
  env: { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: 'com.markeditor.benchmark' }) },
})

const paragraph = '在长文里写作，保留 **重点** 和 English。'.repeat(14) + '\n\n'
const html = readFileSync('web/dist/index.html', 'utf8')
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }
async function measure(size) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mo-benchmark-')))
  const file = join(home, 'article.md')
  const count = Math.ceil(size * 1e6 / Buffer.byteLength(paragraph))
  writeFileSync(file, paragraph.repeat(count))
  const { promise, resolve, reject } = Promise.withResolvers()
  let start, child, timer, poll, rss = 0
  const server = createServer((req, res) => {
    const url = req.url.split('?')[0]
    if (url === '/report' && req.method === 'POST') {
      let body = ''
      req.on('data', chunk => body += chunk)
      req.on('end', () => { res.end(); resolve(body) })
      return
    }
    if (url === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(html.replace('<head>', `<head><script>
        addEventListener('DOMContentLoaded', async () => {
          const frame = () => new Promise(r => requestAnimationFrame(r))
          while (!document.querySelector('#lib-tree') || !document.querySelector('#content p')) await frame()
          if (!await window.__mdFocusEditor()) throw Error('Cannot focus first paragraph')
          const focusMs = Date.now() - ${start}
          const scroller = document.querySelector('#scroller')
          const mounted = () => document.querySelectorAll('#content p').length
          const initial = mounted()
          await new Promise(r => setTimeout(r, 450))
          const samples = []
          for (let i = 1; i <= 45; i++) {
            scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * i / 46
            await frame()
            await frame()
            samples.push(mounted())
          }
          fetch('/report', { method: 'POST', body: JSON.stringify({focusMs, initial, samples}) })
        })
      </script>`))
      return
    }
    if (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(url)) {
      try {
        const data = readFileSync('web/dist' + url)
        res.setHeader('content-type', mime[extname(url)] || 'application/octet-stream')
        return res.end(data)
      } catch {}
    }
    res.writeHead(404).end()
  })
  try {
    server.listen(1420, 'localhost')
    await once(server, 'listening')
    start = Date.now()
    child = spawn('src-tauri/target/debug/Mo', [file], { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } })
    child.once('error', reject)
    child.once('exit', code => reject(Error('Early exit ' + code)))
    timer = setTimeout(() => reject(Error('Timeout')), 90000)
    poll = setInterval(() => {
      try { rss = Math.max(rss, Number(execFileSync('ps', ['-p', String(child.pid), '-o', 'rss=']))) } catch {}
    }, 150)
    const result = JSON.parse(await promise)
    console.log(JSON.stringify({ size, count, rssKiB: rss, ...result }))
  } finally {
    clearTimeout(timer)
    clearInterval(poll)
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    server.close()
    rmSync(home, { recursive: true, force: true })
  }
}
for (let round = 0; round < 3; round++) {
  for (const size of [1, 10, 50]) await measure(size)
}
