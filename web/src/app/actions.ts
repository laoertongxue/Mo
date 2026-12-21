/** 仅声明反向调用的类型。应用入口在启动前一次性接入，避免控制器循环加载。 */
export let updateWholeBand: typeof import('../editor/selection').updateWholeBand
export let updateWelcome: typeof import('./welcome').updateWelcome
export let newDoc: typeof import('../documents/open').newDoc
export let beginEmptyEdit: typeof import('../editor/typing').beginEmptyEdit
export let doOpen: typeof import('../documents/files').doOpen
export let pickNotesRoot: typeof import('../library/notes').pickNotesRoot
export let setSidebarTab: typeof import('./sidebar').setSidebarTab
export let fillWelcomeRecent: typeof import('../documents/recent').fillWelcomeRecent
export let applyPrefs: typeof import('./sidebar').applyPrefs
export let applyDocTags: typeof import('../library/notes').applyDocTags
export let refreshLibrary: typeof import('../library/notes').refreshLibrary
export let openSettings: typeof import('../settings/controller').openSettings

let bound = false

export function connectApp(actions: {
  updateWholeBand: typeof updateWholeBand
  updateWelcome: typeof updateWelcome
  newDoc: typeof newDoc
  beginEmptyEdit: typeof beginEmptyEdit
  doOpen: typeof doOpen
  pickNotesRoot: typeof pickNotesRoot
  setSidebarTab: typeof setSidebarTab
  fillWelcomeRecent: typeof fillWelcomeRecent
  applyPrefs: typeof applyPrefs
  applyDocTags: typeof applyDocTags
  refreshLibrary: typeof refreshLibrary
  openSettings: typeof openSettings
}) {
  if (bound) throw new Error('重复装配 app 回调')
  ;({
    updateWholeBand,
    updateWelcome,
    newDoc,
    beginEmptyEdit,
    doOpen,
    pickNotesRoot,
    setSidebarTab,
    fillWelcomeRecent,
    applyPrefs,
    applyDocTags,
    refreshLibrary,
    openSettings,
  } = actions)
  bound = true
}
