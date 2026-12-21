/** A save only covers the revision that was submitted. Pending input has no revision yet. */
type DocumentState = { id: string; rev: number; dirty: boolean; savedAt: number; restoredPending?: boolean }

export function markSaved(tab: DocumentState, time: number): void {
  tab.dirty = false
  tab.savedAt = time
  tab.restoredPending = false
}

export function canClose(tab: DocumentState, pending: boolean, discardedRev?: number): boolean {
  return !pending && (!tab.dirty || discardedRev === tab.rev)
}

export function canApplyDownload(tab: DocumentState & { path: string }, rev: number, path: string, pending: boolean): boolean {
  return tab.path === path && tab.rev === rev && !tab.dirty && !pending
}
