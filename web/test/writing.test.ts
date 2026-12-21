import assert from 'node:assert/strict'
import {
  historyRows,
  combineChanges,
  diagrams,
  linkSelection,
  splitRatio,
  surround,
  tidyProse,
} from '../src/writing.ts'
import { filterSlashItems } from '../src/slash-menu.ts'

assert.equal(tidyProse('这是Markdown编辑器,你好!'), '这是 Markdown 编辑器，你好！')
assert.equal(tidyProse('第2次,重试?\r\n\r\nA中文。  下一句'), '第 2 次，重试？\r\n\r\nA 中文。下一句')
for (const raw of [
  '[示例A](https://example.org/x)',
  '    代码A',
  '`行内A`',
  '$公式A$',
  '<b>测试A</b>',
  '|第2列|',
  '联系a@b.org',
  'https://example.org/示例A',
  '英文ABC  \n中文',
]) {
  if (raw.startsWith('英文')) assert.equal(tidyProse(raw), '英文 ABC  \n中文')
  else assert.equal(tidyProse(raw), raw)
}
assert.equal(tidyProse(tidyProse('中文A,继续!')), tidyProse('中文A,继续!'))
assert.equal(surround('(', '文字'), '(文字)')
assert.equal(surround('《', '文稿'), '《文稿》')
assert.equal(surround('(', ''), null)
assert.equal(surround('[', '两\n段'), null)
assert.equal(
  linkSelection(' 看这里 ', 'https://site.test/a(b)?x=y'),
  ' [看这里](https://site.test/a%28b%29?x=y) ',
)
for (const url of [
  'javascript:alert(1)',
  'file:///etc/path',
  'http://',
  '普通文字',
  'https://test.test/ a',
  'https://test.test\n后续',
])
  assert.equal(linkSelection('正文', url), null)
assert.equal(linkSelection('a\nb', 'https://site.test'), null)
assert.equal(linkSelection('[已链接]', 'https://site.test'), null)
assert.equal(diagrams.length, 9)
assert.equal(filterSlashItems('mermaid').length, 9)
assert.equal(filterSlashItems('流程图')[0].cmd, 'mermaid-flow')
assert.equal(filterSlashItems('时序')[0].cmd, 'mermaid-sequence')
assert.equal(filterSlashItems('标题 1')[0].cmd, 'h1')
assert.equal(splitRatio(NaN), 50)
assert.equal(splitRatio(-50), 28)
assert.equal(splitRatio(90), 72)
assert.equal(splitRatio(60.4), 60)
const two = '甲😀\r\n\r\n乙'
assert.deepEqual(
  combineChanges(two, [
    { start: 0, end: 1, text: '**甲**' },
    { start: 7, end: 8, text: '**乙**' },
  ]),
  { start: 0, end: 8, text: '**甲**😀\r\n\r\n**乙**' },
)
assert.equal(
  combineChanges(two, [
    { start: 2, end: 4, text: 'x' },
    { start: 3, end: 5, text: 'y' },
  ]),
  null,
)
assert.equal(combineChanges(two, [{ start: 0, end: 1, text: '甲' }]), null)
const versions = historyRows('甲\n乙\n丙', '甲\n新增\n乙\n丙')
assert.equal(versions.added, 1)
assert.equal(versions.removed, 0)
assert.equal(versions.rows.filter((r) => r.same).length, 3)
assert.equal(historyRows('甲\n乙\n丙', '甲\n丙').removed, 1)
const blank = historyRows('甲\n\n乙', '甲\n新增\n\n乙')
assert.equal(blank.added, 1)
assert.equal(blank.removed, 0)
assert.equal(blank.rows[2].same, true)
assert.equal(historyRows('甲\n新增\n\n乙', '甲\n\n乙').removed, 1)
console.log('writing ok')
