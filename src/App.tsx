import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppFooter, type DocSelection } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { AuthorSetting } from "./components/AuthorSetting";
import { Banners } from "./components/Banners";
import { CloseConfirmDialog } from "./components/CloseConfirmDialog";
import { FileTree } from "./components/FileTree";
import { FolderBoard, type BoardTab, type PickSupersede } from "./components/FolderBoard";
import { ReviewDialog } from "./components/ReviewDialog";
import { type ExportMode, MinutesDialog } from "./components/MinutesDialog";
import { NotesPanel, type NoteTarget, type NoteView } from "./components/NotesPanel";
import { OrphanNotes } from "./components/OrphanNotes";
import { SheetViewer, type SheetViewerHandle } from "./components/SheetViewer";
import { ShortcutHelpDialog } from "./components/ShortcutHelpDialog";
import { Viewer, type ViewerHandle } from "./components/Viewer";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { useAuthor } from "./hooks/useAuthor";
import { useCloseGuard } from "./hooks/useCloseGuard";
import { noteLabel, useDeleteUndo } from "./hooks/useDeleteUndo";
import { useDueNotice } from "./hooks/useDueNotice";
import { useFolderNotes } from "./hooks/useFolderNotes";
import { useNoteList } from "./hooks/useNoteList";
import { usePaneLayout, PANE_MIN } from "./hooks/usePaneLayout";
import { usePendingJump } from "./hooks/usePendingJump";
import { useRedSheet } from "./hooks/useRedSheet";
import { useShortcuts } from "./hooks/useShortcuts";
import { useViewerPrefs } from "./hooks/useViewerPrefs";
import { useWorkspace } from "./hooks/useWorkspace";
import { createAnchor } from "./lib/anchor";
import { setNoteDone, type BoardItem, type FolderNote } from "./lib/board";
import { setNoteReview, type Review } from "./lib/review";
import { fieldsOf, fieldsPatch, hasTask, sameFields, type NoteFields } from "./lib/noteMeta";
import { buildNoteViews, cellHighlights as toCellHighlights, summarizeStale, textHighlights } from "./lib/noteViews";
import { type Anchor, nextNoteId, withFields } from "./lib/notesFile";
import { createPlaceAnchor, placeOptions, type PlaceOption } from "./lib/place";
import { sessionOf } from "./lib/session";
import { createCellAnchor } from "./lib/sheet";
import { supersedesOf } from "./lib/supersede";

/** 書きかけのノート。選択範囲に付けるか、全体メモ（付け先の選択肢つき） */
type Draft = DocSelection | { kind: "place"; quote: ""; places: PlaceOption[] };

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
    // 資料を開く直前に呼ばれる（描画の後なので、下で作る list・jump・undo を使える）
    onBeforeOpen: () => {
      setDraft(null);
      setSelection(null);
      setSupersedeFor(null);
      list.reset();
      jump.cancel();
      undo.dismissToast();
    },
    onNotesWritten: (path, json) => due.syncEntry(path, json),
  });
  const {
    notesFile,
    notesRef,
    notesError,
    notesErrorRef,
    notesLoading,
    notesLoadingRef,
    saveState,
    saveError,
    saveErrorRef,
    conflictNotice,
    conflictNoticeRef,
    flushSave,
    updateNotes,
  } = notes;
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
  const supersedeNote = supersedeFor ? notesFile?.notes.find((n) => n.id === supersedeFor) : undefined;
  useEffect(() => {
    if (supersedeFor && !supersedeNote) setSupersedeFor(null);
  }, [supersedeFor, supersedeNote]);
  const folderNotes = useFolderNotes(root, boardOpen || reviewOpen || Boolean(supersedeFor && supersedeNote), currentPath, notesFile);
  const due = useDueNotice(root, currentPath, notesFile);

  // ---------- アンカー解決 ----------

  const views = useMemo(
    () => buildNoteViews(notesFile, doc, docText, slides, pages, headings, (s, e) => viewerRef.current?.locate(s, e) ?? {}),
    [notesFile, docText, doc, slides, pages, headings],
  );
  const list = useNoteList(views);
  const sheet = useRedSheet(currentPath);
  const { activeId, setActiveId, focus } = list;
  const highlights = useMemo(() => textHighlights(views, sheet.isHidden), [views, sheet.isHidden]);
  const cellHighlights = useMemo(() => toCellHighlights(views, sheet.isHidden), [views, sheet.isHidden]);
  const staleSummary = useMemo(() => summarizeStale(views), [views]);

  // ---------- 操作 ----------

  /** 表示テキストができて、アンカーを作れる・解決できる */
  const docReady = !!doc && (doc.kind === "xlsx" || docText !== null);
  const canEdit = docReady && !loadingPath && !notesError && !notesLoading;
  const docReadyRef = useRef(docReady);
  docReadyRef.current = docReady;
  const loadingPathRef = useRef(loadingPath);
  loadingPathRef.current = loadingPath;
  const authorRef = useRef(author);
  authorRef.current = author;

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges();
    sheetRef.current?.clearSelection();
  };

  /** 現在の資料の範囲からアンカーを作る */
  const makeAnchor = (t: NoteTarget): Anchor | null => {
    if (!doc || t.kind === "point" || t.kind === "sheet" || t.kind === "slide" || t.kind === "page") return null;
    if (t.kind === "cell") {
      const sheet = doc.kind === "xlsx" ? doc.book.sheets.find((s) => s.name === t.sheet) : undefined;
      return sheet ? createCellAnchor(sheet, t.range, doc.sha256) : null;
    }
    if (docText === null || doc.kind === "xlsx") return null;
    return createAnchor(docText, t.start, t.end, doc.sha256, viewerRef.current?.locate(t.start, t.end));
  };

  const startDraft = useCallback(() => {
    if (!selection || !canEdit) return;
    setDraft(selection);
    setActiveId(null);
    clearSelection();
  }, [selection, canEdit, setActiveId]);

  /** 全体メモを書き始める。付け先は資料全体か、いま見ている場所（スライド・ページ・シート・見出しの節） */
  const startPlaceDraft = useCallback(() => {
    if (!doc || !canEdit) return;
    const sheet = doc.kind === "xlsx" ? sheetRef.current?.currentSheet() : null;
    const here: PlaceOption[] = sheet ? [{ scope: "sheet", sheet }] : (viewerRef.current?.currentPlaces() ?? []);
    setDraft({ kind: "place", quote: "", places: placeOptions(here) });
    setActiveId(null);
    clearSelection();
  }, [doc, canEdit, setActiveId]);

  const saveDraft = (fields: NoteFields, place?: PlaceOption) => {
    if (!draft || !doc || !canEdit) return;
    const anchor = draft.kind === "place" ? createPlaceAnchor(place ?? { scope: "doc" }, doc.sha256) : makeAnchor(draft);
    if (!anchor) return;
    const now = new Date().toISOString();
    let newId = "";
    const ok = updateNotes((f) => {
      newId = nextNoteId(f.notes, f.invalid);
      return { ...f, notes: [...f.notes, { id: newId, ...fieldsPatch(fields), author, createdAt: now, updatedAt: now, anchor }] };
    });
    if (!ok || !newId) return;
    setDraft(null);
    setActiveId(newId);
    // 追加したノートが絞り込み・検索で隠れないようにする（回は今日の回に切り替える）
    list.unhide({ id: newId, ...fieldsPatch(fields), author, createdAt: now, anchor }, sessionOf({ createdAt: now }));
  };

  const updateFields = (id: string, fields: NoteFields) =>
    updateNotes((f) => ({
      ...f,
      notes: f.notes.map((n) =>
        n.id === id && !sameFields(fieldsOf(n), fields) ? withFields(n, fields, new Date().toISOString(), author) : n,
      ),
    }));

  /** 宿題の完了・質問の回答済み・リスクの解消を切り替える */
  const toggleDone = (id: string) =>
    updateNotes((f) => ({
      ...f,
      notes: f.notes.map((n) => {
        if (n.id !== id || !n.kind || !hasTask(n.kind)) return n;
        return withFields(n, { ...fieldsOf(n), done: !n.done }, new Date().toISOString(), author);
      }),
    }));

  const undo = useDeleteUndo({ root, currentPath, canEdit, updateNotes, onRestored: focus });

  const deleteNote = (id: string) => {
    undo.deleteNote(id);
    if (activeId === id) setActiveId(null);
  };

  /** 資料上の位置へスクロールする */
  const scrollTo = (t: NoteTarget) => {
    if (t.kind === "text") viewerRef.current?.scrollToRange(t.start, t.end);
    else if (t.kind === "point") viewerRef.current?.scrollToRange(t.start, t.start + 1);
    else if (t.kind === "slide") viewerRef.current?.scrollToUnit(t.slide);
    else if (t.kind === "page") viewerRef.current?.scrollToUnit(t.page);
    else if (t.kind === "sheet") sheetRef.current?.scrollToRange(t.sheet, { r1: 0, c1: 0, r2: 0, c2: 0 });
    else sheetRef.current?.scrollToRange(t.sheet, t.range);
  };

  /** ノートを選び、資料の該当箇所へ移動する（資料から見つからないノートは一覧で選ぶだけ） */
  const jumpTo = (v: NoteView) => {
    focus(v.note);
    if (v.target) scrollTo(v.target);
  };

  const jump = usePendingJump({ currentPath, ready: docReady, views, onArrive: jumpTo });

  /** ボードの項目を押したとき: その資料を開き、描画し終えてから該当箇所へ移動する */
  const jumpFromBoard = async (item: FolderNote) => {
    setBoardOpen(false);
    setReviewOpen(false);
    if (item.docPath !== currentPath) await openDoc(item.docPath);
    jump.request(item.docPath, item.note.id);
  };

  /**
   * ボードから宿題を完了・質問を回答済み・リスクを解消にする。
   * 開いている資料はメモリ上のノートを変える（自動保存）。ほかの資料はノートファイルに書き込む
   */
  const setDoneFromBoard = async (item: BoardItem, done: boolean): Promise<string | null> => {
    const now = new Date().toISOString();
    const by = authorRef.current;
    if (item.docPath !== pathRef.current) {
      const err = await folderNotes.setDoneInFile(item, done, now, by);
      if (!err) void due.refresh();
      return err;
    }
    if (!docReadyRef.current || loadingPathRef.current || notesErrorRef.current || notesLoadingRef.current) return "この資料のノートは今は編集できません";
    updateNotes((f) => setNoteDone(f, item.note.id, done, now, by).file);
    return null;
  };

  /**
   * 一問一答カードの「覚えた / まだ」を記録する。
   * 開いている資料はメモリ上のノートを変える（自動保存）。ほかの資料はノートファイルに書き込む
   */
  const gradeCard = async (item: FolderNote, review: Review): Promise<string | null> => {
    if (item.docPath !== pathRef.current) return folderNotes.setReviewInFile(item, review);
    const live = notesRef.current;
    if (!docReadyRef.current || loadingPathRef.current || notesErrorRef.current || notesLoadingRef.current || !live)
      return "この資料のノートは今は編集できません";
    if (!setNoteReview(live, item.note.id, review).found) return "ノートが見つかりません（削除されたか、種類が暗記でなくなりました）";
    updateNotes((f) => setNoteReview(f, item.note.id, review).file);
    return null;
  };

  /** 決定の置き換え元を設定する / 外す（開いている資料のノートだけを書き換える） */
  const setSupersedes = (id: string, target: FolderNote | null) => {
    if (!currentPath) return;
    const link = target ? supersedesOf(target, currentPath) : undefined;
    updateNotes((f) => ({
      ...f,
      notes: f.notes.map((n) => (n.id === id && n.kind === "decision" ? { ...n, supersedes: link, updatedAt: new Date().toISOString() } : n)),
    }));
  };

  const pick: PickSupersede | undefined =
    supersedeFor && currentPath && supersedeNote
      ? {
          docPath: currentPath,
          noteId: supersedeFor,
          label: noteLabel(supersedeNote),
          onPick: (target) => {
            setSupersedes(supersedeFor, target);
            setSupersedeFor(null);
            focus(supersedeNote);
          },
        }
      : undefined;

  const reattach = (id: string) => {
    if (!selection) return;
    const anchor = makeAnchor(selection);
    if (!anchor) return;
    updateNotes((f) => ({
      ...f,
      notes: f.notes.map((n) => (n.id === id ? { ...n, anchor, updatedAt: new Date().toISOString() } : n)),
    }));
    clearSelection();
    setActiveId(id);
  };

  /** 自動追従・推定した位置を現在の版のアンカーとして確定する */
  const confirmReanchor = () => {
    if (!doc) return;
    const byId = new Map(views.map((v) => [v.note.id, v]));
    updateNotes((f) => ({
      ...f,
      notes: f.notes.map((n) => {
        const v = byId.get(n.id);
        if (!v?.target || (!v.stale && v.status === "ok")) return n;
        const anchor = makeAnchor(v.target);
        return anchor ? { ...n, anchor } : n;
      }),
    }));
  };

  /**
   * クリックした位置を含むノートのうち、範囲が最も狭いものを選ぶ（一覧で隠れていれば見えるようにする）。
   * 赤シートの対象なら、見せる・隠すも切り替える
   */
  const activateSmallest = (size: (t: NoteTarget) => number | null) => {
    let best: { v: NoteView; n: number } | null = null;
    for (const v of views) {
      const n = v.target ? size(v.target) : null;
      if (n !== null && (!best || n < best.n)) best = { v, n };
    }
    if (best) {
      sheet.toggle(best.v.note);
      focus(best.v.note);
    } else setActiveId(null);
  };

  const onClickOffset = (off: number) =>
    activateSmallest((t) => (t.kind === "text" && off >= t.start && off < t.end ? t.end - t.start : null));

  const onClickCell = (sheet: string, r: number, c: number) =>
    activateSmallest((t) =>
      t.kind === "cell" && t.sheet === sheet && r >= t.range.r1 && r <= t.range.r2 && c >= t.range.c1 && c <= t.range.c2
        ? (t.range.r2 - t.range.r1 + 1) * (t.range.c2 - t.range.c1 + 1)
        : null,
    );

  const openSearch = useCallback(() => {
    setBoardTab("search");
    setBoardOpen(true);
  }, []);

  const openHelp = useCallback(() => setHelpOpen(true), []);

  useShortcuts({
    enabled: Boolean(root) && !exportMode && !boardOpen && !reviewOpen && !helpOpen && !pick && !closeGuard.pendingReasons,
    canUndo: undo.canUndo,
    onUndo: undo.undo,
    onAddNote: startDraft,
    onAddPlace: startPlaceDraft,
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
        onConfirmStale={canEdit ? confirmReanchor : undefined}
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
                activeId={activeId}
                pending={draft?.kind === "cell" ? draft : null}
                onSelectionChange={(s) => setSelection(s && { kind: "cell", ...s })}
                onAddNote={startDraft}
                onClickCell={onClickCell}
                prefs={viewerPrefs}
              />
            ) : doc && currentPath && doc.kind !== "xlsx" ? (
              <Viewer
                key={currentPath}
                ref={viewerRef}
                doc={doc}
                docPath={currentPath}
                highlights={highlights}
                activeId={activeId}
                pending={draft?.kind === "text" ? draft : null}
                onTextReady={onTextReady}
                onSelectionChange={(s) => setSelection(s && { kind: "text", ...s })}
                onAddNote={startDraft}
                onClickOffset={onClickOffset}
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
                activeId={activeId}
                focusTick={list.focusTick}
                draft={draft}
                hasSelection={!!selection && canEdit}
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
                onAddFromSelection={startDraft}
                onAddPlace={startPlaceDraft}
                canAddPlace={canEdit}
                templates={templates}
                onDraftSave={saveDraft}
                onDraftCancel={() => setDraft(null)}
                onUpdate={updateFields}
                onToggleDone={toggleDone}
                onDelete={deleteNote}
                onJump={(id) => {
                  const v = views.find((x) => x.note.id === id);
                  if (v?.target) jumpTo(v);
                }}
                onReattach={reattach}
                undo={undo.toast}
                onUndo={undo.undo}
                onDismissUndo={undo.dismissToast}
                onPickSupersede={(id) => canEdit && setSupersedeFor(id)}
                onClearSupersede={(id) => setSupersedes(id, null)}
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

      {pick && (
        <FolderBoard
          root={root}
          tab="decisions"
          onTab={() => {}}
          board={folderNotes.board}
          decisions={folderNotes.decisions}
          allNotes={folderNotes.allNotes}
          error={folderNotes.error}
          onJump={(i) => void jumpFromBoard(i)}
          onSetDone={setDoneFromBoard}
          onClose={() => setSupersedeFor(null)}
          pick={pick}
        />
      )}

      {reviewOpen && (
        <ReviewDialog
          cards={folderNotes.cards}
          error={folderNotes.error}
          currentPath={currentPath}
          onGrade={gradeCard}
          onJump={(i) => void jumpFromBoard(i)}
          onClose={() => setReviewOpen(false)}
        />
      )}

      {boardOpen && (
        <FolderBoard
          root={root}
          tab={boardTab}
          onTab={setBoardTab}
          board={folderNotes.board}
          decisions={folderNotes.decisions}
          allNotes={folderNotes.allNotes}
          error={folderNotes.error}
          onJump={(i) => void jumpFromBoard(i)}
          onSetDone={setDoneFromBoard}
          onClose={() => setBoardOpen(false)}
        />
      )}

      {helpOpen && <ShortcutHelpDialog onClose={() => setHelpOpen(false)} />}

      {exportMode && currentPath && (
        <MinutesDialog
          root={root}
          docPath={currentPath}
          views={views}
          session={list.session}
          mode={exportMode}
          onClose={() => setExportMode(null)}
        />
      )}

      {closeGuard.pendingReasons && (
        <CloseConfirmDialog
          reasons={closeGuard.pendingReasons}
          onCancel={closeGuard.cancelClose}
          onConfirm={() => void closeGuard.confirmClose()}
        />
      )}
    </div>
  );
}
