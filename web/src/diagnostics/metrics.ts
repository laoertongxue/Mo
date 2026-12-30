export function median(a: number[]): number {
  if (a.length === 0) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.ceil(s.length / 2) - 1]
}

export function p95(a: number[]): number {
  if (a.length === 0) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.ceil(s.length * 0.95) - 1]
}
