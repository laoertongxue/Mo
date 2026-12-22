import assert from 'node:assert/strict'
import { repeatedTemplate, decodeOpenMeta, type OpenMeta } from '../src/documents/open-meta.ts'

const wire: OpenMeta = {
  path: '/sample.md', byte_len: 70, block_count: 5,
  blocks: [
    [3, 1, 2, 2, 0, 1, 5, 2],
    { kind: 1, lines: 1, chars: 4, u16_start: 15, start_line: 7 },
    [1, 1, 2, 2, 21, 9, 0, 0],
  ],
}
const { blocks } = decodeOpenMeta(wire)
assert.deepEqual(blocks.map(b => b.u16_start), [0, 5, 10, 15, 21])
assert.deepEqual(blocks.map(b => b.start_line), [1, 3, 5, 7, 9])
blocks[0].chars++
assert.equal(blocks[1].chars, 2)
assert.throws(() => decodeOpenMeta({ ...wire, block_count: 6 }), /不完整/)
assert.throws(() => decodeOpenMeta({ ...wire, block_count: 2 }), /无效/)
const table = { kind: 10, lines: 3, chars: 12, table_cols: 1, table_row_chars: [4], u16_start: 0, start_line: 1 }
const repeated = decodeOpenMeta({ ...wire, block_count: 2, blocks: [table, [0, 14, 5]] })
assert.deepEqual(repeated.blocks[1], { ...table, u16_start: 14, start_line: 5 })
repeated.blocks[1].table_row_chars![0]++
assert.equal(table.table_row_chars[0], 4)
assert.throws(() => decodeOpenMeta({ ...wire, block_count: 1, blocks: [[0, 1, 2]] }), /无效/)

assert.equal(repeatedTemplate(repeated.blocks[1]), table)
assert.equal(repeatedTemplate({ ...table }), undefined)
assert.equal(repeatedTemplate(blocks[0]), undefined)
