// 在项目根目录执行 node scripts/generate-icons.mjs，所有尺寸共用同一份矢量字稿。
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'icon-source.svg')
const cli = join(root, 'node_modules/@tauri-apps/cli/tauri.js')
const work = mkdtempSync(join(tmpdir(), 'mo-icons-'))
const generate = (file, out, ...args) =>
  execFileSync(process.execPath, [cli, 'icon', file, '-o', join(work, out), ...args])

// 开发窗口直接把 ICNS 交给 Dock，不能依赖系统替满版方图裁角。
// 1024 画布内居中放置 824 的连续圆角纸面，字和印等比缩放。
const paper = [
  'M512 100H430C314 100 256 100 200 133C172 150 150 172 133 200C100 256 100 314 100 430',
  'V594C100 710 100 768 133 824C150 852 172 874 200 891C256 924 314 924 430 924',
  'H594C710 924 768 924 824 891C852 874 874 852 891 824C924 768 924 710 924 594',
  'V430C924 314 924 256 891 200C874 172 852 150 824 133C768 100 710 100 594 100Z',
].join('')
try {
  const svg = readFileSync(source, 'utf8')
  const marker = '<g id="mo-mark"'
  const sheet = 'M0 0h1024v1024H0z'
  if (!svg.includes(marker) || !svg.includes(sheet)) throw Error('无法定位墨字或纸面，请核对 icon-source.svg')
  const mac = join(work, 'mac.svg')
  writeFileSync(mac, svg.replace(sheet, paper)
    .replace(marker, '<g transform="translate(100 100) scale(.8046875)">' + marker)
    .replace('</svg>', '</g></svg>'))
  generate(source, 'source', '--png', '1024')
  generate(source, 'icons')
  generate(mac, 'mac')
  copyFileSync(join(work, 'mac/icon.icns'), join(work, 'icons/icon.icns'))
  copyFileSync(join(work, 'source/1024x1024.png'), join(root, 'icon-source.png'))
  cpSync(join(work, 'icons'), join(root, 'src-tauri/icons'), { recursive: true })
} finally {
  rmSync(work, { recursive: true, force: true })
}
