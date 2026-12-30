import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { hasTag, mergeTagList } from '../src/tags.ts'

function fixture() {
  class Element {
    children = []
    dataset = {}
    style = { setProperty() {} }
    get firstElementChild() { return this.children[0] }
    classList = { toggle: (name, on) => {
      const classes = new Set(this.className.split(' '))
      if (on) classes.add(name)
      else classes.delete(name)
      this.className = [...classes].join(' ')
    } }
    attrs = {}
    setAttribute(key,value) { this.attrs[key]=value }
    removeAttribute(key) { delete this.attrs[key] }
    addEventListener() {}
    append(...nodes) { for (const node of nodes) node.parentElement = this; this.children.push(...nodes) }
    remove() { this.parentElement.children = this.parentElement.children.filter(n=>n!==this) }
    appendChild(node) { this.append(node) }
    replaceChildren() { this.children = [] }
    set textContent(value) { this.replaceChildren(); this.text = value }
    get textContent() { return (this.text || '') + this.children.map(n => n.textContent).join('') }
    contains(node) { return this.children.includes(node) }
    querySelector(selector) {
      if (selector === '.tree-label') return new Element()
      return this.children.find(n => selector.split('.').slice(1).every(c => n.className?.split(' ').includes(c)))
    }
    querySelectorAll() { return this.children }
    focus() { document.activeElement = this }
    scrollIntoView() {}
  }
  const document = { createElement: () => new Element() }
  const context = { document, hasTag, mergeTagList, openModal: () => () => {}, askInApp: async () => true }
  for (const file of ['library', 'ui/trash']) {
    const source = readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8')
    runInNewContext(stripTypeScriptTypes(source.replace(/^import .*$/gm, '').replace(/^export /gm, '')), context)
  }
  return context
}

const note = path => ({ path, title: '周记', tags: [], starred: false })
test('跨分隔符定位折叠目录中的同名笔记，打开时保留索引路径', () => {
  const c = fixture()
  let opened
  const lib = c.createLibrary({ onOpen: path => { opened = path } })
  const a = note('C:\\Vault\\A\\周记.md')
  lib.setRoot('C:/Vault', 'vault')
  lib.setNotes([a, note('C:/Vault/B/周记.md')])
  lib.el.children.find(n => n.title === 'A').onclick()
  const path = 'c:/vault/a/周记.md'
  lib.setActive(path)
  lib.focusActive()
  assert.equal(c.document.activeElement.dataset.path, a.path)
  assert.equal(lib.findByPath(path), a)
  c.document.activeElement.onclick()
  assert.equal(opened, a.path)
})

test('标签大小写在重扫后变化仍显示筛选结果', () => {
  const lib = fixture().createLibrary({})
  lib.setRoot('/v')
  const n = note('/v/a.md')
  lib.setNotes([{ ...n, tags: ['Mo'] }])
  lib.el.children.find(x => x.dataset.focusKey === 'tag:Mo').onclick()
  lib.setNotes([{ ...n, tags: ['mo'] }])
  assert.equal(lib.el.querySelector('.lib-card')?.dataset.path, n.path)
})

const entry = { id: '1', name: 'a.md', original_path: '/v/a.md', deleted_at: 1, size: 3 }
async function panelWith(handlers) {
  const panel = fixture().createTrashPanel({ list: async () => [entry], ...handlers })
  panel.show()
  await new Promise(resolve => setImmediate(resolve))
  const [, list, foot] = panel.el.children[0].children
  const buttons = () => list.children[0].children[1].children
  return { panel, list, foot, buttons }
}

test('重名恢复成功后打开失败，提示真实落盘路径', async () => {
  const dest = '/v/a (恢复 123).md'
  let restored = false
  const { buttons, foot, list } = await panelWith({
    list: async () => restored ? [] : [entry],
    restore: async () => { restored = true; return dest },
    open: async path => { assert.equal(path, dest); throw Error('busy') },
  })
  await buttons()[0].onclick()
  assert.ok(foot.textContent.includes(dest))
  assert.match(foot.textContent, /打开失败/)
  assert.match(list.textContent, /是空的/)
})

test('恢复期间阻止重复操作，失败后可重试彻底删除并清除旧错误', async () => {
  let calls = 0
  let purged = false
  const { buttons, foot } = await panelWith({
    list: async () => purged ? [] : [entry],
    restore: async () => { calls++; throw Error('busy') },
    purge: async () => { purged = true },
  })
  const [restore, purge] = buttons()
  await Promise.all([restore.onclick(), restore.onclick(), purge.onclick()])
  assert.equal(calls, 1)
  assert.equal(purged, false)
  assert.match(foot.textContent, /busy/)
  await purge.onclick()
  assert.equal(purged, true)
  assert.equal(foot.textContent, '')
})

test('过期回收站响应不能重新显示已删除条目，读取失败清空计数', async () => {
  const late = Promise.withResolvers()
  let calls = 0
  const { panel, list, foot } = await panelWith({
    list: async () => {
      if (++calls === 1) return late.promise
      if (calls === 2) return [entry]
      throw Error('offline')
    },
  })
  await panel.refresh()
  late.resolve([entry])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(list.children.length, 1)
  await panel.refresh()
  assert.match(list.textContent, /offline/)
  assert.equal(foot.textContent, '')
})

test('大小写有歧义时不误选文件，精确路径仍可定位', () => {
  const lib = fixture().createLibrary({})
  for (const root of ['/v', 'C:/v']) {
    const first = note(root + '/Mo.md')
    lib.setRoot(root)
    lib.setNotes([first, note(root + '/mo.md')])
    assert.equal(lib.findByPath(root + '/MO.md'), null)
    assert.equal(lib.findByPath(first.path), first)
  }
})

test('恢复后按实际文件名打开并关闭回收站', async () => {
  const dest = '/v/a (恢复 123-2).md'
  const opened = []
  const { panel, buttons } = await panelWith({
    restore: async () => dest,
    open: async path => opened.push(path),
  })
  await buttons()[0].onclick()
  assert.deepEqual(opened, [dest])
  assert.equal(panel.visible, false)
})

test('关闭回收站后完成的恢复不打断当前文稿', async () => {
  const late = Promise.withResolvers()
  let opened = false
  const { panel, buttons } = await panelWith({
    restore: () => late.promise,
    open: async () => { opened = true },
  })
  const task = buttons()[0].onclick()
  panel.close()
  late.resolve(entry.original_path)
  await task
  assert.equal(opened, false)
})

test('切换文稿只改激活行，重扫时摘要和时间保持最新，筛选与库外标志正确', () => {
  const c=fixture(), lib=c.createLibrary({})
  const notes=[note('/v/a.md'),note('/v/b.md')]
  lib.setRoot('/v','vault')
  lib.setNotes(notes)
  const initial=lib.el.children.slice()
  const [a,b]=initial.filter(el=>el.dataset.path)
  lib.el.scrollTop=320
  b.focus()
  for(let i=0;i<100;i++){
    lib.setActive(notes[i%2].path)
    assert.equal(lib.el.querySelector('.lib-card.on'),i%2 ? b : a)
    assert.equal((i%2 ? a : b).attrs['aria-current'],undefined)
    assert.equal((i%2 ? b : a).attrs['aria-current'],'true')
  }
  lib.setRoot('/v','vault')
  lib.setNotes(notes.map(n=>({...n,preview:'新稿',modified_ms:27})))
  assert.ok(initial.every((row,i)=>row===lib.el.children[i]))
  assert.equal(lib.getNotes()[1].preview,'新稿')
  assert.equal(c.document.activeElement,b)
  assert.equal(lib.el.scrollTop,320)
  lib.setActive('/vault/out.md')
  assert.equal(b.attrs['aria-current'],undefined)
  assert.equal(lib.el.children[0].children[1].title,'/vault/out.md')
  lib.setActive('/v/a.md')
  assert.equal(lib.el.children[0].children.length,1)
  lib.setNotes([{...notes[0],title:'改名'},notes[1]])
  assert.notEqual(lib.el.querySelector('.lib-card.on'),a)
  assert.equal(lib.el.querySelector('.lib-card.on').dataset.path,notes[0].path)
})
