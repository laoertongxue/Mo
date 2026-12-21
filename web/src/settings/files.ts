import { group, hintEl, rowEl, switchEl, paintSwitch, connectionField } from './controls'
import type { Settings, SettingsPanelHandlers } from './types'

export function createFileSettings(h: SettingsPanelHandlers, markDirty: () => void) {
  let notesRoot = ''
  const syncField = (label: string, placeholder: string, type: 'text' | 'password' = 'text') =>
    connectionField(label, placeholder, paintSyncState, type)
  // ---- 文件：笔记目录 + 云同步 + 版本 ----
  const gVault = group('笔记目录')
  const notesRootLabel = document.createElement('span')
  notesRootLabel.className = 'settings-path'
  notesRootLabel.textContent = '还没选择。选一个文件夹后，侧栏会显示里面的笔记。'
  const notesRootBtn = document.createElement('button')
  notesRootBtn.type = 'button'
  notesRootBtn.className = 'settings-inline-action'
  notesRootBtn.textContent = '选择笔记库…'
  notesRootBtn.onclick = () => {
    void h.onPickNotesRoot().then((p) => {
      if (!p) return
      showRoot(p)
      paintSyncState()
      markDirty()
    })
  }
  const notesRootCtl = document.createElement('span')
  notesRootCtl.className = 'settings-path-ctl'
  notesRootCtl.appendChild(notesRootLabel)
  const follow = document.createElement('button')
  follow.type = 'button'
  follow.className = 'settings-inline-action'
  follow.textContent = '退出笔记库'
  follow.onclick = () => {
    showRoot('')
    markDirty()
  }
  function showRoot(path: string) {
    notesRoot = path
    notesRootLabel.textContent = path || '跟随当前文档所在目录'
    notesRootLabel.title = path
    follow.hidden = !path
    notesRootBtn.textContent = path ? '更换笔记库…' : '选择笔记库…'
  }
  notesRootCtl.append(notesRootBtn, follow)
  gVault.appendChild(
    rowEl('本地笔记库', hintEl('退出后，书架跟随当前文件所在目录。不会删除文件或更改同步文件夹。'), notesRootCtl),
  )

  const syncDetails = document.createElement('section')
  syncDetails.className = 'settings-group settings-sync'
  const syncHead = document.createElement('div')
  syncHead.className = 'settings-s3-head'
  const syncSummaryText = document.createElement('p')
  syncSummaryText.className = 'settings-group-label'
  syncSummaryText.textContent = '自建对象存储（删除会双向传播）'
  const syncBadge = document.createElement('span')
  syncBadge.className = 'settings-badge'
  syncHead.appendChild(syncSummaryText)
  syncHead.appendChild(syncBadge)
  syncDetails.appendChild(syncHead)
  const syncBody = document.createElement('div')
  syncBody.className = 'settings-sync-body'
  syncDetails.appendChild(syncBody)

  let syncEnabledOn = false
  let syncAutoOn = false
  let syncHasSecret = false
  let deleteAck = false
  let secretInFile = false
  const ackBox = document.createElement('input')
  ackBox.type = 'checkbox'
  ackBox.onchange = () => {
    deleteAck = ackBox.checked
    if (!deleteAck) {
      syncEnabledOn = false
      syncAutoOn = false
    }
    paintSyncState()
  }
  const enableHint = hintEl('手动或自动同步当前 Markdown')
  const autoHint = hintEl('只同步当前文档的内容变更，不传播删除。')
  const syncEnable = switchEl(
    '启用笔记同步',
    () => syncEnabledOn,
    (v) => {
      if (!deleteAck) return
      syncEnabledOn = v
      if (!v) syncAutoOn = false
      paintSyncState()
    },
  )
  syncBody.appendChild(rowEl('我知道删除会双向传播', hintEl('自动同步只传播内容变更，删除仍要确认。'), ackBox))
  syncBody.appendChild(rowEl('启用笔记同步', enableHint, syncEnable))
  const syncAuto = switchEl(
    '保存后自动同步',
    () => syncAutoOn,
    (v) => {
      if (!deleteAck || !syncEnabledOn) return
      syncAutoOn = v
      paintSyncState()
    },
  )
  syncBody.appendChild(rowEl('保存后自动同步', autoHint, syncAuto))
  const secretFileNote = document.createElement('p')
  secretFileNote.className = 'settings-note'
  secretFileNote.textContent = '将保存在本机设置文件中'
  secretFileNote.hidden = true

  const syncCloud = document.createElement('div')
  syncCloud.hidden = true
  const syncRoot = syncField('同步文件夹', '')
  const syncRootBtn = document.createElement('button')
  syncRootBtn.type = 'button'
  syncRootBtn.className = 'settings-inline-action'
  syncRootBtn.textContent = '选择同步文件夹…'
  syncRootBtn.title = '换同步文件夹不会改上面的笔记库'
  syncRootBtn.onclick = () => {
    void h.onPickSyncRoot().then((p) => {
      if (p) {
        syncRoot.input.value = p
        paintSyncState()
      }
    })
  }
  syncRoot.el.appendChild(syncRootBtn)
  const syncEndpoint = syncField('服务地址', '')
  const syncBucket = syncField('存储桶', '')
  const syncRegion = syncField('区域', '')
  const syncPrefix = syncField('路径前缀', '')
  const syncAccess = syncField('访问密钥', '')
  const syncSecret = syncField('私密密钥', '已保存在系统钥匙串时留空', 'password')
  syncCloud.appendChild(secretFileNote)
  syncCloud.appendChild(syncRoot.el)
  syncCloud.appendChild(syncEndpoint.el)
  const syncGrid = document.createElement('div')
  syncGrid.className = 'settings-field-grid'
  syncGrid.appendChild(syncBucket.el)
  syncGrid.appendChild(syncRegion.el)
  syncCloud.appendChild(syncGrid)
  syncCloud.appendChild(syncPrefix.el)
  syncCloud.appendChild(syncAccess.el)
  syncCloud.appendChild(syncSecret.el)

  const syncNote = document.createElement('p')
  syncNote.className = 'settings-note'
  syncNote.textContent = '这是你自己的对象存储，不是网盘。删除会在本地和远端两边一起发生。换同步文件夹不会改笔记库。'
  syncCloud.appendChild(syncNote)

  const syncTestRow = document.createElement('div')
  syncTestRow.className = 'settings-test-row'
  const syncTest = document.createElement('button')
  syncTest.type = 'button'
  syncTest.className = 'settings-test'
  syncTest.textContent = '测试连接'
  const syncResult = document.createElement('span')
  syncResult.className = 'settings-test-result'
  syncTestRow.appendChild(syncTest)
  syncTestRow.appendChild(syncResult)
  syncCloud.appendChild(syncTestRow)
  syncBody.appendChild(syncCloud)

  const gHistory = group('版本与回收站')
  gHistory.classList.add('settings-history')
  const historySplit = document.createElement('p')
  historySplit.className = 'settings-note'
  historySplit.textContent =
    '删文件进墨的应用数据回收站（可在应用内恢复，不进系统废纸篓）。删版本进版本回收站，不占下面的份数，可以再放回。同步里的删除会在本地和远端一起发生。'
  gHistory.appendChild(historySplit)
  const historyLimit = document.createElement('select')
  for (const n of [50, 100, 200, 500]) {
    const o = document.createElement('option')
    o.value = String(n)
    o.textContent = `${n} 版`
    historyLimit.appendChild(o)
  }
  const historyDays = document.createElement('select')
  for (const [value, label] of [
    ['0', '永久'],
    ['30', '30 天'],
    ['90', '90 天'],
    ['365', '365 天'],
  ]) {
    const o = document.createElement('option')
    o.value = value
    o.textContent = label
    historyDays.appendChild(o)
  }
  gHistory.appendChild(
    rowEl('每个文件保留', hintEl('只数还留着的版本。回收站里的不占名额，也不会被份数挤掉。'), historyLimit),
  )
  gHistory.appendChild(rowEl('保留时长', hintEl('超过天数的旧版本清理'), historyDays))

  function readSync(): Settings['sync'] {
    return {
      enabled: syncEnabledOn,
      auto: syncAutoOn,
      endpoint: syncEndpoint.input.value.trim(),
      bucket: syncBucket.input.value.trim(),
      region: syncRegion.input.value.trim(),
      prefix: syncPrefix.input.value.trim(),
      root: syncRoot.input.value.trim(),
      access_key: syncAccess.input.value.trim(),
      secret_key: syncSecret.input.value,
      has_secret: syncHasSecret || !!syncSecret.input.value,
      secret_in_file: secretInFile,
      delete_ack: deleteAck,
    }
  }

  function paintSyncState(): void {
    const cfg = readSync()
    const testable =
      !!cfg.endpoint && !!cfg.bucket && !!cfg.region && !!cfg.access_key && (!!cfg.secret_key || cfg.has_secret)
    const configured = testable && !!cfg.root
    syncBadge.textContent = cfg.enabled ? (configured ? '已启用' : '配置不完整') : '未启用'
    syncBadge.classList.toggle('on', cfg.enabled && configured)
    paintSwitch(syncEnable, syncEnabledOn)
    paintSwitch(syncAuto, syncAutoOn)
    const gate = '先勾选「我知道删除会双向传播」。'
    syncEnable.disabled = !deleteAck
    syncAuto.disabled = !deleteAck || !cfg.enabled
    enableHint.textContent = deleteAck ? '手动或自动同步当前 Markdown' : gate
    autoHint.textContent = !deleteAck
      ? gate
      : cfg.enabled
        ? '只同步当前文档的内容变更，不传播删除。'
        : '先打开「启用笔记同步」。'
    syncCloud.hidden = !cfg.enabled
    syncTest.disabled = !testable
  }

  syncTest.onclick = () => {
    syncTest.disabled = true
    syncTest.textContent = '测试中…'
    syncResult.textContent = '测试中…'
    syncResult.className = 'settings-test-result'
    h.onTestSync(readSync())
      .then((msg) => {
        syncResult.textContent = msg
        syncResult.className = 'settings-test-result ok'
      })
      .catch((e) => {
        const msg = String(e?.message ?? e).replace(/^Error:\s*/, '')
        syncResult.textContent = msg
        syncResult.className = 'settings-test-result err'
      })
      .finally(() => {
        syncTest.disabled = false
        syncTest.textContent = '测试连接'
        paintSyncState()
      })
  }

  function load(s: Settings) {
    syncEnabledOn = !!s.sync?.enabled
    syncAutoOn = !!s.sync?.auto
    syncHasSecret = !!s.sync?.has_secret || !!s.sync?.secret_key
    deleteAck = !!s.sync?.delete_ack
    ackBox.checked = deleteAck
    secretInFile = !!s.sync?.secret_in_file
    secretFileNote.hidden = !secretInFile
    syncSecret.input.placeholder = secretInFile ? '已写在本机设置文件' : '已保存在系统钥匙串时留空'
    syncRoot.input.value = s.sync?.root ?? ''
    syncEndpoint.input.value = s.sync?.endpoint ?? ''
    syncBucket.input.value = s.sync?.bucket ?? ''
    syncRegion.input.value = s.sync?.region ?? ''
    syncPrefix.input.value = s.sync?.prefix ?? ''
    syncAccess.input.value = s.sync?.access_key ?? ''
    syncSecret.input.value = s.sync?.secret_key ?? ''
    syncResult.textContent = '未测试'
    syncResult.className = 'settings-test-result'
    showRoot(s.notes_root ?? '')
    paintSyncState()
  }

  function resetSync() {
    syncEnabledOn = false
    syncAutoOn = false
    syncHasSecret = false
    deleteAck = false
    ackBox.checked = false
    syncRoot.input.value = ''
    syncEndpoint.input.value = ''
    syncBucket.input.value = ''
    syncRegion.input.value = ''
    syncPrefix.input.value = ''
    syncAccess.input.value = ''
    syncSecret.input.value = ''
    syncResult.textContent = ''
    paintSyncState()
  }

  return {
    gVault,
    syncDetails,
    gHistory,
    historyLimit,
    historyDays,
    load,
    resetSync,
    readSync,
    get notesRoot() {
      return notesRoot
    },
  }
}
