import { invoke } from '@tauri-apps/api/core'
import { caretEl, content } from '/src/app/dom.ts'
import { cur } from '/src/documents/session.ts'
import { editorState } from '/src/editor/session.ts'
import { proxy } from '/src/editor/instance.ts'

// native-experience 的临时文档。走真正的本地文件读取和 WebKit blob 解码。
export async function run({ ck, wait, until, reset, activate, read, type }) {
  const original = await read()
  const owner = cur()
  const canvas = document.createElement('canvas')
  canvas.width = 180
  canvas.height = 90
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#28698c'
  ctx.fillRect(0, 0, 180, 90)
  const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  const saved = await invoke('save_image', {
    tab: owner.id, bytes: new Uint8Array(await png.arrayBuffer()), ext: 'png', folder: '',
  })
  const table = '| 1 | 2 | 3 |\n| --- | --- | --- |\n| 4 | 5 | 6 |'
  const prefix = '现场记录\n\n![现场](' + saved.rel_path + ')\n\n'
  const suffix = '\n\n下文保持原位。'
  const v = editorState.v
  const grid = () => v.nodeAt(2)?.querySelector('table')
  const tab = () => proxy.ta.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Tab', code: 'Tab', bubbles: true, cancelable: true,
  }))
  const settle = async () => {
    await editorState.lastEdit
    await v.whenSettled()
    await wait(65)
  }
  let frame, watcher
  try {
    await reset(prefix + table + suffix)
    await activate(2, table.lastIndexOf('6') + 1)
    const img = await until('#content .blk[data-index="1"] img[data-blob]')
    await img.decode()
    await settle()
    const url = img.src
    // Rust 返回文件系统相对路径，Markdown 渲染器会把中文目录编码为 URL。
    const rel = img.dataset.rel
    const samePath = rel === saved.rel_path || (rel && decodeURI(rel) === saved.rel_path)
    const rect = img.getBoundingClientRect()
    const y = el => el.getBoundingClientRect().top - content.getBoundingClientRect().top
    const top = y(grid())
    ck(img.naturalWidth === 180 && rect.height > 0 && samePath, '本地图解码后尺寸和相对路径正确',
      { expected: saved.rel_path, rel, width: img.naturalWidth, height: rect.height })
    ck(grid().rows[1].cells[2].classList.contains('md-cell'), '本地图解码后光标位于第六格')
    let drift, tail, mutations = 0
    watcher = new MutationObserver(records => { mutations += records.length })
    watcher.observe(img, { attributes: true, attributeFilter: ['src', 'data-blob'] })
    const sample = () => {
      const box = img.getBoundingClientRect()
      const dy = grid() ? y(grid()) - top : 0
      const after = v.nodeAt(3)
      const dt = tail != null && after ? y(after) - tail : 0
      if (!img.isConnected || img.src !== url || !img.naturalWidth || Math.abs(box.height - rect.height) > 1 ||
          Math.abs(box.width - rect.width) > 1 || Math.abs(dy) > 1 || Math.abs(dt) > 1)
        drift ??= { connected: img.isConnected, height: box.height, dy, dt }
      frame = requestAnimationFrame(sample)
    }
    sample()
    const checkCell = col => {
      const cell = grid()?.rows[2]?.cells[col]
      const r = cell?.getBoundingClientRect()
      const c = caretEl.getBoundingClientRect()
      ck(cell?.classList.contains('md-cell') && c.height > 0 && c.left >= r.left && c.left < r.right &&
        c.top + c.height / 2 >= r.top && c.top + c.height / 2 < r.bottom,
      '新增行第 ' + (col + 1) + ' 格光标与单元格重合', [c, r])
    }
    tab()
    await settle()
    checkCell(0)
    tail = y(v.nodeAt(3))
    for (const [col, digit] of ['7', '8', '9'].entries()) {
      if (col) tab()
      type(digit)
      await settle()
      checkCell(col)
    }
    await wait(300)
    checkCell(2)
    const raw = await read()
    ck(raw.startsWith(prefix + table + '\n') && raw.endsWith(suffix) &&
      /^\|\s*7\s*\|\s*8\s*\|\s*9\s*\|$/.test(raw.slice((prefix + table + '\n').length, -suffix.length)),
      '末格 Tab 后 7、8、9 分别写入新增行，前后文不变', raw)
    ck(!drift && mutations === 0 && v.nodeAt(1)?.querySelector('img') === img &&
      img.dataset.rel === rel && img.src === url, '逐帧检查图片节点、地址、尺寸和表格下文位置', { drift, mutations })
    cancelAnimationFrame(frame)
    watcher.disconnect()

    // 第二遍不在按键之间等待，覆盖编辑回包交叠。
    await reset(prefix + table + suffix)
    await activate(2, table.lastIndexOf('6') + 1)
    const fast = await until('#content .blk[data-index="1"] img[data-blob]')
    await fast.decode()
    await settle()
    const fastUrl = fast.src
    for (const digit of '789') {
      tab()
      type(digit)
    }
    await settle()
    await wait(300)
    checkCell(2)
    const burst = await read()
    ck(burst === raw && fast === v.nodeAt(1)?.querySelector('img') && fast.src === fastUrl &&
      fast.naturalWidth === 180, '连续 Tab 7 Tab 8 Tab 9 保留图片并写入相同表格', burst)
  } finally {
    cancelAnimationFrame(frame)
    watcher?.disconnect()
    if (cur() === owner) await reset(original)
  }
}
