import { useCallback, useMemo, useRef, useState } from "react";
import { AppDialogs } from "./components/AppDialogs";
import { AppFooter, type DocSelection } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { AuthorSetting } from "./components/AuthorSetting";
import { Banners } from "./components/Banners";
import { CloseConfirmDialog } from "./components/CloseConfirmDialog";
import { FileTree } from "./components/FileTree";
import type { BoardTab } from "./components/FolderBoard";
import type { ExportMode } from "./components/MinutesDialog";
import { NotesPanel } from "./components/NotesPanel";
import { OrphanNotes } from "./components/OrphanNotes";
import { SheetViewer, type SheetViewerHandle } from "./components/SheetViewer";
import { Viewer, type ViewerHandle } from "./components/Viewer";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { useAuthor } from "./hooks/useAuthor";
import { useCloseGuard } from "./hooks/useCloseGuard";
import { useDueNotice } from "./hooks/useDueNotice";
import { useFolderNotes } from "./hooks/useFolderNotes";
import { useNoteActions, type Draft } from "./hooks/useNoteActions";
import { useNoteList } from "./hooks/useNoteList";
import { PANE_MIN, usePaneLayout } from "./hooks/usePaneLayout";
import { useRedSheet } from "./hooks/useRedSheet";
import { useShortcuts } from "./hooks/useShortcuts";
import { useViewerPrefs } from "./hooks/useViewerPrefs";
import { useWorkspace } from "./hooks/useWorkspace";
import { buildNoteViews, cellHighlights as toCellHighlights, summarizeStale, textHighlights } from "./lib/noteViews";

export default function App() {
  const [selection, setSelection] = useState<DocSelection | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const editingNotesRef = useRef(0);
  const onNoteEditingChange = useCallback((editing: boolean) => {
    editingNotesRef.current = Math.max(0, editingNotesRef.current + (editing ? 1 : -1));
  }, []);
  const [exportMode, setExportMode] = useState<ExportMode | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [boardTab, setBoardTab] = useState<BoardTab>("tasks");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** 置き換え元を選んでいる決定（開いている資料のノート ID） */
  const [supersedeFor, setSupersedeFor] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const { layout, toggleLayout, paneSize, treeWidth, splitRef, startResize, startTreeResize } = usePaneLayout();
  const viewerPrefs = useViewerPrefs();

  const viewerRef = useRef<ViewerHandle>(null);
  const sheetRef = useRef<SheetViewerHandle>(null);

  const {
    root,
    docs,
    orphans,
    currentPath,
    loadingPath,
    pathRef,
    doc,
    docText,
    slides,
    pages,
    headings,
    error,
    configError,
    templates,
    notice,
    dismissNotice,
    relinkNotes,
    notes,
    openFolder,
    openDoc,
    pickFolder,
    recentFolders,
    removeRecentFolder,
    onTextReady,
  } = useWorkspace({
    // 資料を開く直前に呼ばれる（描画の後なので、下で作る list・actions を使える）
    onBeforeOpen: () => {
      setDraft(null);
      setSelection(null);
      setSupersedeFor(null);
      list.reset();
      actions.cancelJump();
      actions.undo.dismissToast();
    },
    onNotesWritten: (path, json) => due.syncEntry(path, json),
  });
  const { notesFile, notesError, saveState, saveError, saveErrorRef, conflictNotice, conflictNoticeRef, flushSave } = notes;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const closeGuard = useCloseGuard({
    flushSave,
    getState: () => ({
      hasUnsavedDraft: draftRef.current !== null || editingNotesRef.current > 0,
      saveError: saveErrorRef.current,
      conflictNotice: conflictNoticeRef.current,
    }),
  });
  const { author, setting: authorSetting, gitName, setSetting: setAuthorSetting } = useAuthor(root);
  const hasSupersedeNote = Boolean(supersedeFor && notesFile?.notes.some((n) => n.id === supersedeFor));
  const folderNotes = useFolderNotes(root, boardOpen || reviewOpen || hasSupersedeNote, currentPath, notesFile);
  const due = useDueNotice(root, currentPath, notesFile);

  // ---------- アンカー解決 ----------

  const views = useMemo(
    () => buildNoteViews(notesFile, doc, docText, slides, pages, headings, (s, e) => viewerRef.current?.locate(s, e) ?? {}),
    [notesFile, docText, doc, slides, pages, headings],
  );
  const list = useNoteList(views);
  const sheet = useRedSheet(currentPath);
  const highlights = useMemo(() => textHighlights(views, sheet.isHidden), [views, sheet.isHidden]);
  const cellHighlights = useMemo(() => toCellHighlights(views, sheet.isHidden), [views, sheet.isHidden]);
  const staleSummary = useMemo(() => summarizeStale(views), [views]);

  // ---------- ノート操作 ----------

  const closeModals = useCallback(() => {
    setBoardOpen(false);
    setReviewOpen(false);
  }, []);

  const actions = useNoteActions({
    root,
    currentPath,
    loadingPath,
    pathRef,
    doc,
    docText,
    author,
    selection,
    draft,
    setDraft,
    supersedeFor,
    setSupersedeFor,
    notes,
    views,
    list,
    sheet,
    folderNotes,
    due,
    viewerRef,
    sheetRef,
    openDoc,
    onCloseModals: closeModals,
  });

  const openSearch = useCallback(() => {
    setBoardTab("search");
    setBoardOpen(true);
  }, []);

  const openHelp = useCallback(() => setHelpOpen(true), []);

  useShortcuts({
    enabled: Boolean(root) && !exportMode && !boardOpen && !reviewOpen && !helpOpen && !actions.pick && !closeGuard.pendingReasons,
    canUndo: actions.undo.canUndo,
    onUndo: actions.undo.undo,
    onAddNote: actions.startDraft,
    onAddPlace: actions.startPlaceDraft,
    onOpenSearch: openSearch,
    onOpenHelp: openHelp,
  });

  // ---------- 描画 ----------

  if (!root) {
    return (
      <>
        <WelcomeScreen
          error={error}
          recentFolders={recentFolders}
          onPickFolder={pickFolder}
          onOpenFolder={(r) => void openFolder(r)}
          onRemoveRecent={(r) => void removeRecentFolder(r)}
        />
        {closeGuard.pendingReasons && (
          <CloseConfirmDialog
            reasons={closeGuard.pendingReasons}
            onCancel={closeGuard.cancelClose}
            onConfirm={() => void closeGuard.confirmClose()}
          />
        )}
      </>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <AppHeader
        root={root}
        currentPath={currentPath}
        treeOpen={treeOpen}
        onToggleTree={() => setTreeOpen((o) => !o)}
        layout={layout}
        onToggleLayout={toggleLayout}
        recentFolders={recentFolders}
        onPickFolder={pickFolder}
        onOpenFolder={(r) => void openFolder(r)}
        onRemoveRecent={(r) => void removeRecentFolder(r)}
        onOpenBoard={() => {
          if (boardTab === "search") setBoardTab("tasks");
          setBoardOpen(true);
        }}
        onOpenSearch={openSearch}
        onOpenReview={() => setReviewOpen(true)}
        onOpenHelp={openHelp}
        author={<AuthorSetting author={author} setting={authorSetting} gitName={gitName} onChange={setAuthorSetting} />}
        saveState={saveState}
        saveError={saveError}
        hasNotesFile={!!notesFile}
        redSheet={currentPath ? sheet : null}
      />

      <Banners
        errors={[error, notesError, saveError, configError]}
        notice={notice}
        onDismissNotice={dismissNotice}
        dueNotice={due.notice}
        onShowBoard={() => {
          setBoardTab("tasks");
          setBoardOpen(true);
        }}
        onDismissDue={due.dismiss}
        conflictNotice={conflictNotice}
        onDismissConflict={notes.dismissConflict}
        invalid={notesFile && currentPath ? { path: currentPath, count: notesFile.invalid.length } : null}
        stale={staleSummary}
        onConfirmStale={actions.canEdit ? actions.confirmReanchor : undefined}
      />

      <div className="flex min-h-0 flex-1">
        {treeOpen && (
          <>
            <aside
              className="min-h-0 shrink-0 overflow-auto"
              style={{ width: treeWidth, maxWidth: `calc(100% - ${layout === "side" ? PANE_MIN * 2 : PANE_MIN}px)` }}
            >
              <FileTree key={root} docs={docs} current={currentPath} onOpen={(p) => void openDoc(p)} />
              <OrphanNotes orphans={orphans} docs={docs} onRelink={relinkNotes} />
            </aside>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="ファイル一覧の幅を調整"
              title="ドラッグでファイル一覧の幅を変更"
              onPointerDown={startTreeResize}
              className="pane-resizer pane-resizer-v"
            />
          </>
        )}

        <div ref={splitRef} className={`flex min-h-0 min-w-0 flex-1 ${layout === "side" ? "flex-row" : "flex-col"}`}>
          <main className="relative isolate min-h-0 min-w-0 flex-1" aria-busy={Boolean(loadingPath)}>
            {doc && currentPath && doc.kind === "xlsx" ? (
              <SheetViewer
                key={currentPath}
                ref={sheetRef}
                book={doc.book}
                warnings={doc.warnings}
                highlights={cellHighlights}
                activeId={list.activeId}
                pending={draft?.kind === "cell" ? draft : null}
                onSelectionChange={(s) => setSelection(s && { kind: "cell", ...s })}
                onAddNote={actions.startDraft}
                onClickCell={actions.onClickCell}
                prefs={viewerPrefs}
              />
            ) : doc && currentPath && doc.kind !== "xlsx" ? (
              <Viewer
                key={currentPath}
                ref={viewerRef}
                doc={doc}
                docPath={currentPath}
                highlights={highlights}
                activeId={list.activeId}
                pending={draft?.kind === "text" ? draft : null}
                onTextReady={onTextReady}
                onSelectionChange={(s) => setSelection(s && { kind: "text", ...s })}
                onAddNote={actions.startDraft}
                onClickOffset={actions.onClickOffset}
                prefs={viewerPrefs}
              />
            ) : !loadingPath ? (
              <div className="flex h-full items-center justify-center text-dim">-- 左の一覧から資料を選択 --</div>
            ) : null}
            {loadingPath && (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-30 flex items-center justify-center bg-bg/80 backdrop-blur-[1px]"
              >
                <div className="max-w-[80%] border border-line bg-panel px-4 py-2.5 text-center shadow-[0_4px_14px_rgba(0,0,0,0.4)]">
                  <div className="text-bright">読み込み中...</div>
                  <div className="mt-1 truncate text-xs text-dim" title={loadingPath}>
                    {loadingPath}
                  </div>
                </div>
              </div>
            )}
          </main>

          <div
            role="separator"
            aria-orientation={layout === "side" ? "vertical" : "horizontal"}
            aria-label="ノート欄のサイズを調整"
            title="ドラッグでサイズ変更"
            onPointerDown={startResize}
            className={`pane-resizer ${layout === "side" ? "pane-resizer-v" : "pane-resizer-h"}`}
          />

          <aside
            className="min-h-0 min-w-0 shrink-0"
            style={
              layout === "side"
                ? { width: paneSize, maxWidth: `calc(100% - ${PANE_MIN}px)` }
                : { height: paneSize, maxHeight: `calc(100% - ${PANE_MIN}px)` }
            }
          >
            {currentPath && (
              <NotesPanel
                items={list.sortedViews}
                activeId={list.activeId}
                focusTick={list.focusTick}
                draft={draft}
                hasSelection={!!selection && actions.canEdit}
                sortMode={list.sortMode}
                onSortMode={list.setSortMode}
                filter={list.filter}
                onFilter={list.setFilter}
                counts={list.counts}
                sessions={list.sessions}
                session={list.session}
                onSession={list.setSession}
                query={list.query}
                onQuery={list.setQuery}
                onExportMinutes={() => setExportMode("minutes")}
                onExportStudyNote={() => setExportMode("study")}
                onAddFromSelection={actions.startDraft}
                onAddPlace={actions.startPlaceDraft}
                canAddPlace={actions.canEdit}
                templates={templates}
                onDraftSave={actions.saveDraft}
                onDraftCancel={() => setDraft(null)}
                onUpdate={actions.updateFields}
                onToggleDone={actions.toggleDone}
                onDelete={actions.deleteNote}
                onJump={actions.jumpToId}
                onReattach={actions.reattach}
                undo={actions.undo.toast}
                onUndo={actions.undo.undo}
                onDismissUndo={actions.undo.dismissToast}
                onPickSupersede={(id) => actions.canEdit && setSupersedeFor(id)}
                onClearSupersede={(id) => actions.setSupersedes(id, null)}
                isHidden={sheet.isHidden}
                isSheetCovered={sheet.isCovered}
                onToggleSheet={sheet.toggle}
                onEditingChange={onNoteEditingChange}
              />
            )}
          </aside>
        </div>
      </div>

      <AppFooter selection={selection} isSheet={doc?.kind === "xlsx"} />

      <AppDialogs
        root={root}
        currentPath={currentPath}
        views={views}
        session={list.session}
        folderNotes={folderNotes}
        pick={actions.pick}
        onClosePick={() => setSupersedeFor(null)}
        boardOpen={boardOpen}
        boardTab={boardTab}
        onBoardTab={setBoardTab}
        onCloseBoard={() => setBoardOpen(false)}
        reviewOpen={reviewOpen}
        onCloseReview={() => setReviewOpen(false)}
        helpOpen={helpOpen}
        onCloseHelp={() => setHelpOpen(false)}
        exportMode={exportMode}
        onCloseExport={() => setExportMode(null)}
        onJump={(i) => void actions.jumpFromBoard(i)}
        onSetDone={actions.setDoneFromBoard}
        onGradeCard={actions.gradeCard}
        closeGuard={closeGuard}
      />
    </div>
  );
}
