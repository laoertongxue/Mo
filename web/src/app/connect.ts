import * as appActions from './actions'
import * as documentsActions from '../documents/actions'
import * as editorActions from '../editor/actions'
import * as libraryActions from '../library/actions'
import { openNavigator, openRecentDocument } from './palette'
import { applyPrefs, setSidebarTab } from './sidebar'
import { renderStats, reportFailure, updateDocInfo } from './status'
import { offerAutosaveOnce } from './updates'
import { updateWelcome } from './welcome'
import { doOpen, renameCurrentDoc } from '../documents/files'
import { newDoc, openDoc } from '../documents/open'
import { fillWelcomeRecent, rememberRecent } from '../documents/recent'
import { writeDraft } from '../documents/drafts'
import { saveTab, updateTitle } from '../documents/save'
import { closeTab, gotoTab, renderTabBar } from '../documents/tabs'
import { activateBlock } from '../editor/activation'
import { drawCaret } from '../editor/caret'
import { nudgeFindClear, paintFindMarks } from '../editor/find-marks'
import { editingSource } from '../editor/focus'
import { placeProxySel } from '../editor/formatting'
import { insertImage } from '../editor/media'
import { applyEdit } from '../editor/patch'
import { jumpTo } from '../editor/search'
import { clearSpan, drawSpan, syncImeStrip, syncWholeSelection, updateWholeBand } from '../editor/selection'
import { syncSourceView } from '../editor/source'
import { clearCellRange, paintTableCell } from '../editor/tables'
import { beginEmptyEdit, moveTableInput } from '../editor/typing'
import { revealSourceOffset } from '../editor/writing-actions'
import { showCard } from '../export/preview'
import { jumpToDocLine } from '../library/backlinks'
import { applyDocTags, pickNotesRoot, refreshLibrary } from '../library/notes'
import { setOutline } from '../library/outline'
import { searchVault } from '../library/search'
import { openSettings } from '../settings/controller'

let connected = false

/** 启动前装配跨模块回调；业务模块不导入本文件。 */
export function connectActions() {
  if (connected) return
  appActions.connectApp({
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
  })
  documentsActions.connectDocuments({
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
  })
  editorActions.connectEditor({
    moveTableInput,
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
    beginEmptyEdit,
    paintFindMarks,
    nudgeFindClear,
    showCard,
    activateBlock,
    editingSource,
    revealSourceOffset,
    applyEdit,
    placeProxySel,
  })
  libraryActions.connectLibrary({
    pickNotesRoot,
    applyPrefs,
    openNavigator,
    searchVault,
    jumpTo,
    setOutline,
    openDoc,
    jumpToDocLine,
    reportFailure,
  })
  for (const [group, actions] of Object.entries({ appActions, documentsActions, editorActions, libraryActions })) {
    for (const [name, fn] of Object.entries(actions)) {
      if (typeof fn !== 'function') throw new Error(`未装配回调 ${group}.${name}`)
    }
  }
  connected = true
}

export function requireActions() {
  if (!connected) throw new Error('应用启动前必须先装配回调')
}
