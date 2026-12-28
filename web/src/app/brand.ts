import artwork from '../../../icon-source.svg?raw'

export const MO_MOTTO = '墨落纸上，文现眼前。'

// 和 Dock 用同一份矢量字稿。界面中只保留字与朱印，纸色随当前外观切换。
let mark: SVGSVGElement | undefined
export function inkMark(): SVGSVGElement {
  if (!mark) {
    const source = new DOMParser().parseFromString(artwork, 'image/svg+xml')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '82 82 860 860')
    svg.setAttribute('aria-label', '墨')
    svg.setAttribute('role', 'img')
    svg.classList.add('mo-mark')
    for (const id of ['mo-mark', 'mo-seal']) {
      const part = document.importNode(source.getElementById(id)!, true)
      part.removeAttribute('id')
      if (id === 'mo-mark') part.setAttribute('fill', 'currentColor')
      svg.append(part)
    }
    mark = svg
  }
  return mark.cloneNode(true) as SVGSVGElement
}
