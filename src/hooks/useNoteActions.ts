import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { DocSelection } from "../components/AppFooter";
import type { PickSupersede } from "../components/FolderBoard";
import type { NoteTarget, NoteView } from "../components/NotesPanel";
import type { SheetViewerHandle } from "../components/SheetViewer";
import type { ViewerHandle } from "../components/Viewer";
import { createAnchor } from "../lib/anchor";
import { setNoteDone, type BoardItem, type FolderNote } from "../lib/board";
import type { LoadedDoc } from "../lib/document";
import { fieldsOf, fieldsPatch, hasTask, sameFields, type NoteFields } from "../lib/noteMeta";
import { nextNoteId, withFields, type Anchor } from "../lib/notesFile";
import { createPlaceAnchor, placeOptions, type PlaceOption } from "../lib/place";
import { setNoteReview, type Review } from "../lib/review";
import { sessionOf } from "../lib/session";
import { createCellAnchor } from "../lib/sheet";
import { supersedesOf } from "../lib/supersede";
import { noteLabel, useDeleteUndo } from "./useDeleteUndo";
import type { useDueNotice } from "./useDueNotice";
import type { useFolderNotes } from "./useFolderNotes";
import type { useNoteList } from "./useNoteList";
import type { useNotesStore } from "./useNotesStore";
import { usePendingJump } from "./usePendingJump";
import type { useRedSheet } from "./useRedSheet";

/** 書きかけのノート。選択範囲に付けるか、全体メモ（付け先の選択肢つき） */
export type Draft = DocSelection | { kind: "place"; quote: ""; places: PlaceOption[] };

interface Options {
  root: string | null;
  currentPath: string | null;
  loadingPath: string | null;
  pathRef: RefObject<string | null>;
  doc: LoadedDoc | null;
  docText: string | null;
  author: string | undefined;
  selection: DocSelection | null;
  draft: Draft | null;
  setDraft: (d: Draft | null) => void;
  supersedeFor: string | null;
  setSupersedeFor: (id: string | null) => void;
  notes: ReturnType<typeof useNotesStore>;
  views: NoteView[];
  list: ReturnType<typeof useNoteList>;
  sheet: ReturnType<typeof useRedSheet>;
  folderNotes: ReturnType<typeof useFolderNotes>;
  due: ReturnType<typeof useDueNotice>;
  viewerRef: RefObject<ViewerHandle | null>;
  sheetRef: RefObject<SheetViewerHandle | null>;
  openDoc: (path: string) => Promise<void>;
  onCloseModals: () => void;
}

/**
 * ノートの作成・編集・削除（Undo 付き）・再紐付け・決定の置き換え・ボード連携・ジャンプを集約する。
 */
export function useNoteActions({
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
  onCloseModals,
}: Options) {
  const { notesFile, notesRef, notesError, notesErrorRef, notesLoading, notesLoadingRef, updateNotes } = notes;
  const { activeId, setActiveId, focus } = list;

  const supersedeNote = supersedeFor ? notesFile?.notes.find((n) => n.id === supersedeFor) : undefined;
  useEffect(() => {
    if (supersedeFor && !supersedeNote) setSupersedeFor(null);
  }, [supersedeFor, supersedeNote, setSupersedeFor]);

  /** 表示テキストができて、アンカーを作れる・解決できる */
  const docReady = !!doc && (doc.kind === "xlsx" || docText !== null);
  const canEdit = docReady && !loadingPath && !notesError && !notesLoading;
  const docReadyRef = useRef(docReady);
  docReadyRef.current = docReady;
  const loadingPathRef = useRef(loadingPath);
  loadingPathRef.current = loadingPath;
  const authorRef = useRef(author);
  authorRef.current = author;

  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    sheetRef.current?.clearSelection();
  }, [sheetRef]);

  /** 現在の資料の範囲からアンカーを作る */
  const makeAnchor = (t: NoteTarget): Anchor | null => {
    if (!doc || t.kind === "point" || t.kind === "sheet" || t.kind === "slide" || t.kind === "page") return null;
    if (t.kind === "cell") {
      const s = doc.kind === "xlsx" ? doc.book.sheets.find((x) => x.name === t.sheet) : undefined;
      return s ? createCellAnchor(s, t.range, doc.sha256) : null;
    }
    if (docText === null || doc.kind === "xlsx") return null;
    return createAnchor(docText, t.start, t.end, doc.sha256, viewerRef.current?.locate(t.start, t.end));
  };

  const startDraft = useCallback(() => {
    if (!selection || !canEdit) return;
    setDraft(selection);
    setActiveId(null);
    clearSelection();
  }, [selection, canEdit, setDraft, setActiveId, clearSelection]);

  /** 全体メモを書き始める。付け先は資料全体か、いま見ている場所（スライド・ページ・シート・見出しの節） */
  const startPlaceDraft = useCallback(() => {
    if (!doc || !canEdit) return;
    const curSheet = doc.kind === "xlsx" ? sheetRef.current?.currentSheet() : null;
    const here: PlaceOption[] = curSheet ? [{ scope: "sheet", sheet: curSheet }] : (viewerRef.current?.currentPlaces() ?? []);
    setDraft({ kind: "place", quote: "", places: placeOptions(here) });
    setActiveId(null);
    clearSelection();
  }, [doc, canEdit, sheetRef, viewerRef, setDraft, setActiveId, clearSelection]);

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
    onCloseModals();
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
    if (!docReadyRef.current || loadingPathRef.current || notesErrorRef.current || notesLoadingRef.current) {
      return "この資料のノートは今は編集できません";
    }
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
    if (!docReadyRef.current || loadingPathRef.current || notesErrorRef.current || notesLoadingRef.current || !live) {
      return "この資料のノートは今は編集できません";
    }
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

  const onClickCell = (sheetName: string, r: number, c: number) =>
    activateSmallest((t) =>
      t.kind === "cell" && t.sheet === sheetName && r >= t.range.r1 && r <= t.range.r2 && c >= t.range.c1 && c <= t.range.c2
        ? (t.range.r2 - t.range.r1 + 1) * (t.range.c2 - t.range.c1 + 1)
        : null,
    );

  const jumpToId = (id: string) => {
    const v = views.find((x) => x.note.id === id);
    if (v?.target) jumpTo(v);
  };

  return {
    canEdit,
    pick,
    undo,
    cancelJump: jump.cancel,
    startDraft,
    startPlaceDraft,
    saveDraft,
    updateFields,
    toggleDone,
    deleteNote,
    jumpToId,
    jumpFromBoard,
    setDoneFromBoard,
    gradeCard,
    setSupersedes,
    reattach,
    confirmReanchor,
    onClickOffset,
    onClickCell,
  };
}
