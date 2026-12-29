import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const repo = new URL('../../', import.meta.url)
const version = JSON.parse(readFileSync(new URL('package.json', repo), 'utf8')).version
const pages = ['README.md', 'docs/guide.md', 'docs/releases/v' + version + '.md']

for (const page of pages) {
  test(page + ' 内嵌截图有固定来源和对应的仓库原图', () => {
    const file = new URL(page, repo)
    const md = readFileSync(file, 'utf8')
    const refs = [...md.matchAll(/\[!\[([^\]]+)\]\((https:\/\/cdn\.jsdelivr\.net\/gh\/laoertongxue\/Mo@([0-9a-f]{40})\/(docs\/(?:screenshots\/)?[\w-]+\.png))\)\]\(([^)]+)\)/g)]
    assert.ok(refs.length, '缺少示例图')
    assert.equal(refs.length, [...md.matchAll(/!\[[^\]]*\]\([^)]*\.png\)/g)].length, '截图需保留原图入口')
    for (const [, label, , revision, path, original] of refs) {
      const local = new URL(path, repo)
      const fallback = original.startsWith('https:')
        ? 'https://github.com/laoertongxue/Mo/blob/' + revision + '/' + path : local.href
      assert.equal(new URL(original, file).href, fallback, label)
      const image = readFileSync(local)
      assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', path)
      assert.ok(image.readUInt32BE(16) >= 800 && image.readUInt32BE(20) >= 480, path)
      assert.equal(image.subarray(-8, -4).toString('ascii'), 'IEND', path)
    }
  })
}
