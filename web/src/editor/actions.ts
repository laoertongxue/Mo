/** 仅声明反向调用的类型。应用入口在启动前一次性接入，避免控制器循环加载。 */
export let clearSpan: typeof import('./selection').clearSpan
export let paintTableCell: typeof import('./tables').paintTableCell
export let syncImeStrip: typeof import('./selection').syncImeStrip
export let drawSpan: typeof import('./selection').drawSpan
export let insertImage: typeof import('./media').insertImage
export let syncSourceView: typeof import('./source').syncSourceView
export let drawCaret: typeof import('./caret').drawCaret
export let syncWholeSelection: typeof import('./selection').syncWholeSelection
export let clearCellRange: typeof import('./tables').clearCellRange
export let renderTabBar: typeof import('../documents/tabs').renderTabBar
export let updateTitle: typeof import('../documents/save').updateTitle
export let moveTableInput: typeof import('./typing').moveTableInput
export let beginEmptyEdit: typeof import('./typing').beginEmptyEdit
export let paintFindMarks: typeof import('./find-marks').paintFindMarks
export let nudgeFindClear: typeof import('./find-marks').nudgeFindClear
export let showCard: typeof import('../export/preview').showCard
export let activateBlock: typeof import('./activation').activateBlock
export let editingSource: typeof import('./focus').editingSource
export let revealSourceOffset: typeof import('./writing-actions').revealSourceOffset
export let applyEdit: typeof import('./patch').applyEdit
export let placeProxySel: typeof import('./formatting').placeProxySel

let bound = false

export function connectEditor(actions: {
  clearSpan: typeof clearSpan
  paintTableCell: typeof paintTableCell
  syncImeStrip: typeof syncImeStrip
  drawSpan: typeof drawSpan
  insertImage: typeof insertImage
  syncSourceView: typeof syncSourceView
  drawCaret: typeof drawCaret
  syncWholeSelection: typeof syncWholeSelection
  clearCellRange: typeof clearCellRange
  renderTabBar: typeof renderTabBar
  updateTitle: typeof updateTitle
  moveTableInput: typeof moveTableInput
  beginEmptyEdit: typeof beginEmptyEdit
  paintFindMarks: typeof paintFindMarks
  nudgeFindClear: typeof nudgeFindClear
  showCard: typeof showCard
  activateBlock: typeof activateBlock
  editingSource: typeof editingSource
  revealSourceOffset: typeof revealSourceOffset
  applyEdit: typeof applyEdit
  placeProxySel: typeof placeProxySel
}) {
  if (bound) throw new Error('重复装配 editor 回调')
  ;({
    clearSpan,
    paintTableCell,
    syncImeStrip,
    drawSpan,
    insertImage,
    syncSourceView,
    drawCaret,
    syncWholeSelection,
    clearCellRange,
    renderTabBar,
    updateTitle,
    moveTableInput,
    beginEmptyEdit,
    paintFindMarks,
    nudgeFindClear,
    showCard,
    activateBlock,
    editingSource,
    revealSourceOffset,
    applyEdit,
    placeProxySel,
  } = actions)
  bound = true
}
