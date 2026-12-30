/** 仅声明反向调用的类型。应用入口在启动前一次性接入，避免控制器循环加载。 */
export let offerAutosaveOnce: typeof import('../app/updates').offerAutosaveOnce
export let renameCurrentDoc: typeof import('./files').renameCurrentDoc
export let gotoTab: typeof import('./tabs').gotoTab
export let writeDraft: typeof import('./drafts').writeDraft
export let saveTab: typeof import('./save').saveTab
export let closeTab: typeof import('./tabs').closeTab
export let openDoc: typeof import('./open').openDoc
export let renderStats: typeof import('../app/status').renderStats
export let updateDocInfo: typeof import('../app/status').updateDocInfo
export let refreshLibrary: typeof import('../library/notes').refreshLibrary
export let applyEdit: typeof import('../editor/patch').applyEdit
export let syncSourceView: typeof import('../editor/source').syncSourceView
export let rememberRecent: typeof import('./recent').rememberRecent
export let openRecentDocument: typeof import('../app/palette').openRecentDocument
export let updateTitle: typeof import('./save').updateTitle

let bound = false

export function connectDocuments(actions: {
  offerAutosaveOnce: typeof offerAutosaveOnce
  renameCurrentDoc: typeof renameCurrentDoc
  gotoTab: typeof gotoTab
  writeDraft: typeof writeDraft
  saveTab: typeof saveTab
  closeTab: typeof closeTab
  openDoc: typeof openDoc
  renderStats: typeof renderStats
  updateDocInfo: typeof updateDocInfo
  refreshLibrary: typeof refreshLibrary
  applyEdit: typeof applyEdit
  syncSourceView: typeof syncSourceView
  rememberRecent: typeof rememberRecent
  openRecentDocument: typeof openRecentDocument
  updateTitle: typeof updateTitle
}) {
  if (bound) throw new Error('重复装配 documents 回调')
  ;({
    offerAutosaveOnce,
    renameCurrentDoc,
    gotoTab,
    writeDraft,
    saveTab,
    closeTab,
    openDoc,
    renderStats,
    updateDocInfo,
    refreshLibrary,
    applyEdit,
    syncSourceView,
    rememberRecent,
    openRecentDocument,
    updateTitle,
  } = actions)
  bound = true
}
