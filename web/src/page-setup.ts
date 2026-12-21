/** 打印和 PDF 使用同一组页面参数；修改在设置页完成后才生效。 */
export const papers = ['A4', 'Letter'] as const
export const margins = ['12mm', '16mm', '20mm', '24mm'] as const

export function rememberedPage() {
  const paper = localStorage.getItem('md-pdf-paper')
  const margin = localStorage.getItem('md-pdf-margin')
  return {
    paper: papers.find((item) => item === paper) ?? 'A4',
    margin: margins.find((item) => item === margin) ?? '16mm',
  }
}

export function pageSelect(values: readonly string[]) {
  const select = document.createElement('select')
  for (const value of values) select.add(new Option(value, value))
  return select
}

export function savePage(paper: string, margin: string) {
  localStorage.setItem('md-pdf-paper', paper)
  localStorage.setItem('md-pdf-margin', margin)
}
