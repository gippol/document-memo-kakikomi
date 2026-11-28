import { useCallback, useEffect, useState } from "react";
import type { Note, NotesFile } from "../lib/notesFile";
import { lastDeletedIndex, pushDeleted, removeNote, restoreNote, type DeletedNote } from "../lib/undo";

/** 削除の取り消しのお知らせを出しておく時間（Ctrl+Z はその後も効く） */
const UNDO_TOAST_MS = 10_000;

/** お知らせに出すノートの名前（コメントの 1 行目か、付けた文言） */
export function noteLabel(n: { comment: string; anchor: { quote: string } }): string {
  const first = n.comment.trim().split(/\r?\n/)[0];
  const s = (first || n.anchor.quote || "（コメントなし）").replace(/\s+/g, " ");
  return s.length > 40 ? s.slice(0, 40) + "…" : s;
}

/**
 * ノートの削除と取り消し。資料ごとに新しい順で戻せる（ほかの資料を開いても履歴は残り、フォルダを開き直すと消える）。
 * 削除した直後は「削除しました [元に戻す]」のお知らせを出す。
 */
export function useDeleteUndo(opts: {
  root: string | null;
  currentPath: string | null;
  canEdit: boolean;
  updateNotes(fn: (f: NotesFile) => NotesFile): void;
  /** 戻したノート（一覧で選んで見せる） */
  onRestored(note: Note): void;
}) {
  const { root, currentPath, canEdit, updateNotes, onRestored } = opts;
  /** 新しいものが末尾。資料ごとに最後のものから戻す */
  const [deleted, setDeleted] = useState<DeletedNote[]>([]);
  /** 「削除しました [元に戻す]」を出しているノートの ID */
  const [toast, setToast] = useState<string | null>(null);

  const deleteNote = (id: string) => {
    if (!currentPath) return;
    const out: { deleted: DeletedNote | null } = { deleted: null };
    updateNotes((f) => {
      const r = removeNote(f, id, currentPath);
      out.deleted = r.deleted;
      return r.file;
    });
    if (out.deleted) {
      const d = out.deleted;
      setDeleted((list) => pushDeleted(list, d));
      setToast(id);
    }
  };

  /** この資料で最後に削除したノートを元の位置に戻す */
  const undo = useCallback(() => {
    const i = lastDeletedIndex(deleted, currentPath);
    if (i < 0 || !canEdit) return;
    const d = deleted[i];
    updateNotes((f) => restoreNote(f, d));
    setDeleted((list) => list.filter((x) => x !== d));
    setToast(null);
    onRestored(d.note);
  }, [deleted, currentPath, canEdit, updateNotes, onRestored]);

  // フォルダを開き直したら履歴を捨てる
  useEffect(() => setDeleted([]), [root]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), UNDO_TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);

  const dismissToast = useCallback(() => setToast(null), []);

  const last = deleted[lastDeletedIndex(deleted, currentPath)];
  return {
    deleteNote,
    undo,
    /** この資料に戻せる削除があるか（Ctrl+Z を受けるか） */
    canUndo: last !== undefined,
    /** お知らせに出す内容（出さないときは null） */
    toast: toast && last?.note.id === toast ? { label: noteLabel(last.note) } : null,
    dismissToast,
  };
}
