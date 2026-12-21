/** 仅声明反向调用的类型。应用入口在启动前一次性接入，避免控制器循环加载。 */
export let pickNotesRoot: typeof import('./notes').pickNotesRoot
export let applyPrefs: typeof import('../app/sidebar').applyPrefs
export let openNavigator: typeof import('../app/palette').openNavigator
export let searchVault: typeof import('./search').searchVault
export let jumpTo: typeof import('../editor/search').jumpTo
export let setOutline: typeof import('./outline').setOutline
export let openDoc: typeof import('../documents/open').openDoc
export let jumpToDocLine: typeof import('./backlinks').jumpToDocLine
export let reportFailure: typeof import('../app/status').reportFailure

let bound = false

export function connectLibrary(actions: {
  pickNotesRoot: typeof pickNotesRoot
  applyPrefs: typeof applyPrefs
  openNavigator: typeof openNavigator
  searchVault: typeof searchVault
  jumpTo: typeof jumpTo
  setOutline: typeof setOutline
  openDoc: typeof openDoc
  jumpToDocLine: typeof jumpToDocLine
  reportFailure: typeof reportFailure
}) {
  if (bound) throw new Error('重复装配 library 回调')
  ;({
    pickNotesRoot,
    applyPrefs,
    openNavigator,
    searchVault,
    jumpTo,
    setOutline,
    openDoc,
    jumpToDocLine,
    reportFailure,
  } = actions)
  bound = true
}
