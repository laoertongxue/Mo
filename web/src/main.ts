import { connectActions } from './app/connect'
import { main } from './app/startup'

async function start() {
  const shell = document.getElementById('app')!
  try {
    connectActions()
    // WebKit 有时先执行入口模块，再完成外链样式表。保持原生 hidden，直到首屏样式可用。
    const styled = () => getComputedStyle(document.documentElement).getPropertyValue('--mo-hit').trim()
    if (!styled() && document.readyState !== 'complete') {
      await new Promise<void>(resolve => window.addEventListener('load', () => resolve(), { once: true }))
    }
    if (!styled()) throw new Error('应用样式加载失败')
    // 此时允许测量和首键聚焦，首屏排好后由 main 移除 aria-busy。
    shell.hidden = false
    await main()
  } catch (error) {
    console.error('墨启动失败', error)
    // 首屏之后的异步异常不能遮住已经可以编辑的文稿。
    if (!shell.hasAttribute('aria-busy')) return
    shell.hidden = true
    const notice = document.getElementById('startup-error')!
    notice.hidden = false
    notice.querySelector('button')!.onclick = () => location.reload()
  }
}

void start()
