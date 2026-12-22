/** 自检要的全量样本。日常按键不往这里堆。 */
export const latencies: number[] = []
/** 状态栏用的固定窗口。 */
export const LAT_WIN = 128
export const latWindow: number[] = []

export const timing = {
  collectAllLat: false,
  // 写完样式后再次读取矩形会强制布局。只有窗口诊断需要这两个读数。
  measureCaret: typeof location !== 'undefined' && /[?&](selftest|verify|diag)(?:=|&|$)/.test(location.search),
  /** 光标定位偏差（px）：代理 textarea 位置 vs 渲染层 caret 矩形。 */
  caretDev: { dx: 0, dy: 0 },
}
