import { requireWindowOptIn, singleLaunch } from './native-test-guard.mjs'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { once } from 'node:events'

// Run from the project root. Build with a separate app ID to avoid the user's running instance.
requireWindowOptIn()
const launch = singleLaunch(spawn)
if (process.platform !== 'darwin') throw Error('This benchmark requires macOS and WebKit.')
execFileSync('npm', ['run', 'build'], { stdio: ['ignore', 2, 2] })
execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'Mo'], {
  stdio: ['ignore', 2, 2],
  env: { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: 'com.markeditor.benchmark' }) },
})

// --editing keeps the original three-size workload intact and runs an additional suite.
const editing = process.argv.includes('--editing')
// 同时开启高差异内容与编辑回读验证，保留两类单独样本的测量口径。
const editedDistinct = process.argv.includes('--edited-distinct')
const editedScroll = process.argv.includes('--edited-scroll') || editedDistinct
const scrollTest = process.argv.includes('--scroll') || editedScroll
const varied = process.argv.includes('--varied')
const distinct = process.argv.includes('--distinct') || editedDistinct
const idle = process.argv.includes('--idle')
const endurance = process.argv.includes('--endurance')
if ([editing, scrollTest, varied, distinct && !editedDistinct, idle, endurance].filter(Boolean).length > 1) throw Error('一次只能选择一种测试模式')
const paragraph = '在长文里写作，保留 **重点** 和 English。'.repeat(14) + '\n\n'
const html = readFileSync('web/dist/index.html', 'utf8')
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }
const mixed = [
  '## 山水与城市',
  '| 站点 | 距离 |\n| --- | --- |\n| 渡口 | 3 km |\n| 石桥 | 5 km |',
  '![地图](map.svg)',
  '$$\nE = mc^2\n$$',
  '```js\nconst 城市 = ["杭州", "上海"]\n```',
  '```mermaid\nflowchart LR\n  A[渡口] --> B[石桥]\n```',
  paragraph.trim(),
].join('\n\n') + '\n\n'
// 段落包含独立编号，每段从固定的句子池中抽取十句，确保新旧版本样本逐字节一致。
function variedText(count) {
  let seed = 1337
  const pick = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed
  }
  const words = Array.from('清晨大雨之后江南渡船终于靠岸杨柳春风过去的河边几棵松树玻璃窗台上水汽散开记忆里正在发生改变灯光沿着石阶城市天色逐渐明亮')
  const sentences = Array.from({ length: 1024 }, () =>
    Array.from({ length: 23 }, () => words[(pick() >>> 8) % words.length]).join('') + '。')
  return Array.from({ length: count }, (_, i) =>
    '第' + String(i).padStart(6, '0') + '段 ' +
    Array.from({ length: 10 }, () => sentences[(pick() >>> 12) % sentences.length]).join('') +
    ' **记录**\n\n').join('')
}

// 标题、距离、图片说明、公式、代码、图表节点及正文均有独立内容。
function distinctText(count) {
  return Array.from({length: count}, (_, i) => mixed
    .replace('山水与城市', '山水与城市 ' + i)
    .replace('3 km', (i + 3) + ' km')
    .replace('地图', '地图' + i)
    .replace('mc^2', 'mc^2 + ' + i)
    .replace('杭州', '杭州' + i)
    .replace('石桥]', '石桥' + i + ']')
    .replace('在长文里', '在第' + i + '篇长文里')).join('')
}

// WebKit 的独立进程由系统托管。仅统计随测试应用启动且随其退出的唯一实例。
function webkitProcesses() {
  return execFileSync('ps', ['-axo', 'pid=,rss=,comm='], {encoding: 'utf8'}).split('\n').flatMap(line => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+.*\/com\.apple\.WebKit\.(WebContent|GPU|Networking)$/)
    return m ? [{pid: Number(m[1]), rssKiB: Number(m[2]), role: m[3]}] : []
  })
}

async function measure(size, complex = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mo-benchmark-')))
  const file = join(home, 'article.md')
  const unit = complex ? mixed : paragraph
  const count = idle ? 1 : Math.ceil(size * 1e6 / Buffer.byteLength(unit))
  if (complex) writeFileSync(join(home, 'map.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><circle cx="60" cy="30" r="25" fill="green"/></svg>')
  const body = varied ? variedText(count) : distinct ? distinctText(count) : unit.repeat(count)
  const source = (editing || scrollTest || distinct || endurance ? '春江潮水。\n\n' : '') + body
  writeFileSync(file, source)
  const { promise, resolve, reject } = Promise.withResolvers()
  const existing = new Set(idle ? webkitProcesses().map(p => p.pid) : [])
  let start, child, timer, poll, rss = 0
  const checkpoints = []
  const server = createServer((req, res) => {
    const url = req.url.split('?')[0]
    if (endurance && url === '/checkpoint') {
      checkpoints.push(Number(execFileSync('ps', ['-p', String(child.pid), '-o', 'rss='])))
      res.end('ok')
      return
    }
    if (url === '/report' && req.method === 'POST') {
      req.setEncoding('utf8')
      let body = ''
      req.on('data', chunk => body += chunk)
      req.on('end', () => { res.end(); resolve(body) })
      return
    }
    if (url === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(html.replace('<head>', `<head><script>
        const reportFailure = message => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(message) }) })
        addEventListener('unhandledrejection', event => reportFailure(event.reason))
        // WebKit 在被遮挡时会停发动画帧，不能将其误报为解析或渲染耗时。
        setTimeout(() => {
          if (document.hidden) reportFailure('测试窗口不可见，无法测量动画帧。已挂载块数 ' +
            document.querySelectorAll('#content .blk').length)
        }, 6000)
        addEventListener('DOMContentLoaded', async () => {
          const frame = () => new Promise(r => requestAnimationFrame(r))
          while (document.querySelector('#app[aria-busy]') || !document.querySelector('#lib-tree') || !document.querySelector('#content p')) await frame()
          if (!await window.__mdFocusEditor()) throw Error('Cannot focus first paragraph')
          const focusMs = Date.now() - ${start}
          const stages = {navigation: Math.round(performance.timeOrigin - ${start}), focus: Math.round(performance.now())}
          for (const mark of performance.getEntriesByType('mark')) {
            if (mark.name.startsWith('mo-')) stages[mark.name] = Math.round(mark.startTime)
          }
          const scroller = document.querySelector('#scroller')
          const mounted = () => document.querySelectorAll('#content p').length
          const initial = mounted()
          await new Promise(r => setTimeout(r, 450))
          if (${idle}) {
            await new Promise(r => setTimeout(r, 1800))
            fetch('/report', { method: 'POST', body: JSON.stringify({focusMs, stages, initial}) })
            return
          }
          if (${editedScroll}) {
            const ta = document.querySelector('textarea.md-proxy')
            ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
            ta.setRangeText('新稿', ta.value.length, ta.value.length, 'end')
            ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '新稿' }))
            ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '新稿' }))
            const deadline = performance.now() + 4000
            while (document.querySelector('#content p')?.textContent !== '春江潮水。新稿') {
              if (performance.now() > deadline) throw Error('edit missing before scroll')
              await frame()
            }
          }
          if (${scrollTest || distinct}) {
            // 每次跳到远处，测到对应视口块真正加入 DOM 为止，不能用帧间隔代替。
            const waits = [], frameCounts = []
            const v = window.__md
            const jump = async part => {
              const start = performance.now()
              scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * part
              let frames = 0
              do {
                await frame()
                frames++
                if (performance.now() - start > 5000) throw Error('viewport mount timeout')
              } while (!v.nodeAt(v.viewportBlock())?.isConnected)
              waits.push(performance.now() - start)
              frameCounts.push(frames)
            }
            for (let i = 1; i <= 45; i++) await jump(i / 46)
            await jump(0)
            const start = performance.now()
            const ready = () => ['table', '.md-mermaid svg', '.katex', 'img[data-blob]']
              .every(selector => !!document.querySelector('#content ' + selector))
            while (!ready() && performance.now() - start < 10000) await frame()
            const settleMs = performance.now() - start
            if (${editedScroll} && (document.querySelector('#content p')?.textContent !== '春江潮水。新稿' ||
              !(await window.__mdSource()).startsWith('春江潮水。新稿\\n'))) throw Error('edit lost after scroll')
            fetch('/report', { method: 'POST', body: JSON.stringify({focusMs, stages, waits, frameCounts, edited: ${editedScroll},
              hydrated: ready(), settleMs}) })
            return
          }
          const ime = [], dom = [], slow = []
          if (${editing || endurance}) {
            const ta = document.querySelector('textarea.md-proxy')
            const text = '春江潮水。'
            let expected = text
            for (let i = 0; i < ${endurance ? 1200 : 100}; i++) {
              const data = '中文写作'[i % 4]
              if (${endurance} && i % 100 === 0) await fetch('/checkpoint')
              if (${endurance} && i && i % 100 === 0) {
                scroller.scrollTop = scroller.scrollHeight * i / 1200
                await frame()
                await frame()
                if (!await window.__mdFocusEditor()) throw Error('focus lost on return')
                if (ta.value !== expected) throw Error('source lost on return at ' + i)
              }
              expected += data
              // 分开记录 DOM 正文改变和下一帧可读两个时间点。帧采样受刷新率限制。
              let changed
              const observer = new MutationObserver(() => {
                if (changed === undefined && document.querySelector('#content p')?.textContent === expected) {
                  changed = performance.now()
                }
              })
              observer.observe(document.querySelector('#content'), {childList:true, subtree:true, characterData:true})
              const start = performance.now()
              ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
              ta.setRangeText(data, ta.value.length, ta.value.length, 'end')
              ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }))
              ta.dispatchEvent(new InputEvent('input', { bubbles: true, data }))
              const dispatchMs = performance.now() - start
              while (document.querySelector('#content p')?.textContent !== expected) {
                if (performance.now() - start > 4000) {
                  fetch('/report',{method:'POST',body:JSON.stringify({error:'IME mismatch',i,actual:document.querySelector('#content p')?.textContent})})
                  return
                }
                await frame()
              }
              const elapsed = performance.now() - start
              observer.disconnect()
              ime.push(elapsed)
              const updateMs = changed === undefined ? elapsed : changed - start
              dom.push(updateMs)
              if (updateMs > 12 || elapsed > 32) {
                const [ipcMs, patchMs] = window.__mdEditTimings.slice(-2)
                slow.push({i, dispatchMs, ipcMs, patchMs, updateMs, elapsed, at: Math.round(start)})
              }
            }
            if (!(await window.__mdSource()).startsWith(expected + '\\n')) {
              fetch('/report',{method:'POST',body:'{"error":"IME source mismatch"}'})
              return
            }
          }
          const samples = []
          for (let i = 1; i <= 45; i++) {
            scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * i / 46
            await frame()
            await frame()
            samples.push(mounted())
          }
          fetch('/report', { method: 'POST', body: JSON.stringify({focusMs, stages, initial, samples, ...(ime.length ? {ime, dom, slow} : {})}) })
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
    child = launch('src-tauri/target/debug/Mo', [file], { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } })
    child.once('error', reject)
    child.once('exit', code => reject(Error('Early exit ' + code)))
    timer = setTimeout(() => reject(Error('Timeout')), 90000)
    poll = setInterval(() => {
      try { rss = Math.max(rss, Number(execFileSync('ps', ['-p', String(child.pid), '-o', 'rss=']))) } catch {}
    }, 150)
    const result = JSON.parse(await promise)
    if (result.error || ((scrollTest || distinct) && !result.hydrated)) throw Error(JSON.stringify(result))
    if (endurance) result.rssEvery100KiB = checkpoints
    if (idle) {
      // 进程退出前记录物理占用；它与 ps 的 RSS 是两种不同口径。
      const candidates = webkitProcesses().filter(p => !existing.has(p.pid))
      const summary = execFileSync('vmmap', ['-summary', String(child.pid)], {encoding: 'utf8'})
      const footprint = summary.match(/^Physical footprint:\s+([\d.]+)M/m)
      if (!footprint) throw Error('vmmap physical footprint unavailable')
      result.physicalMiB = Number(footprint[1])
      result.idleKiB = Number(execFileSync('ps', ['-p', String(child.pid), '-o', 'rss=']))
      clearInterval(poll)
      const exited = once(child, 'exit')
      child.kill()
      await exited
      await new Promise(r => setTimeout(r, 700))
      const remaining = new Set(webkitProcesses().map(p => p.pid))
      result.helpers = {}
      for (const {role, pid, rssKiB} of candidates) {
        if (!remaining.has(pid) && candidates.filter(p => p.role === role).length === 1) {
          result.helpers[role] = rssKiB
        }
      }
    }
    console.log(JSON.stringify({ size, count, bytes: Buffer.byteLength(source), rssKiB: rss, ...(varied ? { varied } : {}), ...(editing ? { complex } : {}), ...result }))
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
// One invocation = one native process. No retry or size loop, including on timeout.
const size = Number(process.argv.find(arg => arg.startsWith('--size='))?.slice(7) ?? (varied ? 50 : 1))
if (![1, 10, 50].includes(size)) throw Error('请选择 --size=1、10 或 50')
await measure(idle ? 0 : size, distinct || endurance || scrollTest || process.argv.includes('--complex'))
