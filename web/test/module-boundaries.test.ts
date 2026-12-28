// 用构建工具的 TypeScript 解析器检查真实依赖，忽略编译时类型和按需加载边。
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { posix } from 'node:path'
import { parseSync } from 'vite'
import { sourceFile } from './sources.ts'

const root = new URL('../src/', import.meta.url)
const files = readdirSync(root, { recursive: true }).map((name) => name.replaceAll('\\', '/'))
const deps = new Map<string, string[]>()
for (const file of files.filter((f) => f.endsWith('.ts'))) {
  const { program, errors } = parseSync(file, sourceFile(file))
  assert.deepEqual(errors, [], file)
  const imports: string[] = []
  for (const node of program.body) {
    if (
      node.type !== 'ImportDeclaration' &&
      node.type !== 'ExportAllDeclaration' &&
      node.type !== 'ExportNamedDeclaration'
    )
      continue
    if (node.importKind === 'type' || node.exportKind === 'type') continue
    if (node.specifiers?.length && node.specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type'))
      continue
    const name = node.source?.value
    if (!name?.startsWith('.') || name.endsWith('.css')) continue
    if (name.endsWith('.svg?raw')) {
      assert.ok(existsSync(new URL(name.slice(0, -4), new URL(file, root))), 'Missing SVG: ' + name)
      continue
    }
    const target = posix.join(posix.dirname(file), name.endsWith('.ts') ? name : name + '.ts')
    assert.notEqual(target, 'main.ts', file + ' must not depend on startup')
    if (file.startsWith('ui/'))
      assert.ok(
        !/^(app|editor|documents|library)\//.test(target),
        file + ' must receive business actions via callbacks',
      )
    imports.push(target)
  }
  deps.set(file, imports)
}
const done = new Set<string>()
function visit(file: string, stack: string[]) {
  if (done.has(file)) return
  assert.ok(!stack.includes(file), 'Circular runtime imports: ' + [...stack, file].join(' → '))
  assert.ok(deps.has(file), 'Missing local dependency: ' + file)
  for (const name of deps.get(file)!) visit(name, [...stack, file])
  done.add(file)
}
visit('main.ts', [])
assert.ok(!done.has('diagnostics/verify.ts'), 'self tests should load only in diagnostic mode')
for (const file of deps.keys()) visit(file, [])
const styles = [...sourceFile('style.css').matchAll(/@import ['"]\.\/(styles\/[^'"]+)['"]/g)].map((m) => m[1])
assert.deepEqual(
  styles.sort(),
  files.filter((f) => f.startsWith('styles/') && f.endsWith('.css')).sort(),
  'all styles must load exactly once',
)
console.log('checked', deps.size, 'modules and', styles.length, 'stylesheets')
