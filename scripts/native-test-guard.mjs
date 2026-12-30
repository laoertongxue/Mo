// Windowed QA is deliberately opt-in. A test must never respawn after closing its single process.
export function requireWindowOptIn(argv = process.argv) {
  if (!argv.includes('--allow-one-window')) {
    throw new Error('未启动图形应用。此测试会显示窗口，请只在专用测试桌面上显式选择 --allow-one-window。日常无窗口验证请使用 npm test。')
  }
}

export function singleLaunch(spawn) {
  let launched = false
  return (...args) => {
    if (launched) throw new Error('本次测试已启动过一个窗口，已阻止再次启动')
    launched = true
    return spawn(...args)
  }
}
