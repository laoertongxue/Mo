// 跨模块的接线断言读取真实源文件；样式沿用入口声明的级联顺序。
import { parseSync } from 'vite'
import { readdirSync, readFileSync } from 'node:fs'

export function sourceFile(name: string) {
  return readFileSync(new URL('../src/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
}

export const modules = (...names: string[]) => names.map((name) => sourceFile(name + '.ts')).join('\n')

// 读取实际函数声明，避免依赖下一个函数的名字、位置或缩进。
export function functionSource(file: string, name: string): string {
  const source = sourceFile(file + '.ts')
  const { program } = parseSync(file + '.ts', source)
  for (const node of program.body) {
    const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node
    if (decl?.type === 'FunctionDeclaration' && decl.id?.name === name) {
      return source.slice(decl.start, decl.end)
    }
  }
  throw new Error('Missing function ' + file + ' / ' + name)
}

// 旧的跨文件禁用项检查扫描当前目录，不维护易过期的文件清单。
const sources = readdirSync(new URL('../src/', import.meta.url), { recursive: true })
  .map(path => path.replaceAll('\\', '/'))
  .filter(path => path.endsWith('.ts') && path.includes('/'))
  .sort()
export const appSource = () => sources.map(sourceFile).join('\n')
export const uiSource = () => sources.filter(path => /^(ui|settings)\//.test(path)).map(sourceFile).join('\n')
export const settingsSource = () => sources.filter(path => path.startsWith('settings/')).map(sourceFile).join('\n')
export function styles() {
  const imports = sourceFile('style.css').matchAll(/@import '\.\/([^']+)'/g)
  return Array.from(imports, ([, file]) => sourceFile(file)).join('\n')
}
