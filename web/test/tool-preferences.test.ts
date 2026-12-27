import { tableDeleteColAt, tableSetColWidth, tableColWidths } from '../src/markup-edit.ts'
import assert from 'node:assert/strict'
import { alignColumns, insertTableRow } from '../src/editor/table-tools.ts'
import { editImage, changeImagePath, resetImageWidth } from '../src/editor/image-tools.ts'
import { availableChords, orderedCommands, readCommands, recordCommand, storeCommands } from '../src/command-preferences.ts'

const table = '| A | B |\r\n|:---|---:|\r\n| x | y |\r\n| z | w |'
assert.equal(insertTableRow(table, 2, 0), table.replace('| z', '|  |  |\r\n| z'))
assert.equal(alignColumns(table, 0, 1, 1, 'center'), table.replace('---:|', ':---:|'))
assert.equal(alignColumns(table, 0, 0, 1, 'right'), table.replace(':---|', '---:|'))
const src = '![甲](a.png) [链接](a.png) `![示例](a.png)` ![乙](a.png){width=88}'
assert.equal(editImage(src, 'a.png', 1, resetImageWidth), src.replace('{width=88}', ''))
assert.equal(editImage(src, 'a.png', 1, s => changeImagePath(s, 'b 1.png')), src.replace('乙](a.png)', '乙](b%201.png)'))
assert.equal(editImage(src, 'a.png', 3, resetImageWidth), src)
let raw = ''
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: () => raw, setItem: (_: string, value: string) => { raw = value },
} })
const cmds = ['one','two','three','trash-file','sync'].map(id => ({ id, group:'工具', label:id, run() {} }))
const key = availableChords(cmds)[0]!
storeCommands({ pinned: ['two','two','trash-file','unknown'], recent: ['one','two'], keys: {one:key,two:key,sync:key} })
assert.deepEqual(readCommands(cmds), { pinned:['two'], recent:['one','two'], keys:{one:key} })
recordCommand(cmds,'sync')
recordCommand(cmds,'three')
assert.deepEqual(orderedCommands(cmds).map(c=>c.id), ['two','three','one','trash-file','sync'])
raw = '{'
assert.deepEqual(readCommands(cmds), {pinned:[], recent:[], keys:{}})

const single = tableDeleteColAt(table, 0)
assert.equal(single, '| B |\r\n|---:|\r\n| y |\r\n| w |')
assert.equal(tableDeleteColAt(single, 0), single)
assert.deepEqual(tableColWidths(tableDeleteColAt(tableSetColWidth(table, 1, 125), 0)), [125])
assert.ok(tableDeleteColAt(table.replace(' x ', ' x\\|x '), 1).includes(' x\\|x '))
