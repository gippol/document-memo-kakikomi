import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errMsg, NOTES_CONFLICT } from "../lib/api";
import { collectBoard, collectFolderNotes, setNoteDone, type BoardItem, type FolderNote, type NotesFileEntry } from "../lib/board";
import { collectDecisions } from "../lib/ledger";
import { collectAllNotes } from "../lib/noteSearch";
import { NOTES_SUFFIX, parseNotesFile, serializeNotesFile, type NotesFile } from "../lib/notesFile";
import { isCard, setNoteReview, type Review } from "../lib/review";

/**
 * フォルダ全体のノート（宿題・質問ボード・決定事項の台帳・一問一答カード）のデータ。
 * 開いている間だけノートファイルを読み、外部でノートファイルが変わったら読み直す。
 * 開いている資料のノートは、未保存の編集を含むメモリ上のものを使う。
 */
export function useFolderNotes(root: string | null, open: boolean, currentPath: string | null, notesFile: NotesFile | null) {
  const [entries, setEntries] = useState<NotesFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef(root);
  rootRef.current = root;
  const openRef = useRef(open);
  openRef.current = open;
  const reqSeq = useRef(0);

  const reload = useCallback(async () => {
    const r = rootRef.current;
    if (!r || !openRef.current) return;
    const seq = ++reqSeq.current;
    try {
      const list = await api.listAllNotes(r);
      if (seq !== reqSeq.current || !openRef.current || rootRef.current !== r) return;
      setEntries(list);
      setError(null);
    } catch (e) {
      if (seq !== reqSeq.current || !openRef.current || rootRef.current !== r) return;
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    if (!open) {
      ++reqSeq.current;
      setEntries(null);
      setError(null);
      return;
    }
    setError(null);
    void reload();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const un = api.onFsChanged((paths) => {
      if (!alive || !paths.some((p) => p.endsWith(NOTES_SUFFIX))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (alive) void reload();
      }, 300);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, [open, root, reload]);

  const current = useMemo(() => (currentPath && notesFile ? { path: currentPath, file: notesFile } : null), [currentPath, notesFile]);
  const board = useMemo(() => (entries ? collectBoard(entries, current) : null), [entries, current]);
  const decisions = useMemo(() => (entries ? collectDecisions(entries, current) : null), [entries, current]);
  const allNotes = useMemo(() => (entries ? collectAllNotes(entries, current) : null), [entries, current]);
  const cards = useMemo(() => (entries ? collectFolderNotes(entries, current, (i) => (isCard(i.note) ? i : null)) : null), [entries, current]);

  /**
   * 開いていない資料のノートファイルの 1 つのノートを変える。
   * ノートファイルを読み直して、そのノートだけ変えて書き込む（読んでから書くまでに外部で変更されていたら書き込まない）。
   * 失敗したら理由を返す。終わったら一覧を読み直す
   */
  const updateInFile = useCallback(
    async (item: FolderNote, fn: (f: NotesFile) => { file: NotesFile; found: boolean }): Promise<string | null> => {
      const r = rootRef.current;
      if (!r) return null;
      try {
        const json = await api.readNotes(r, item.docPath);
        if (json === null) return `${item.docPath}${NOTES_SUFFIX} が見つかりません`;
        const out = fn(parseNotesFile(json, item.docPath));
        if (!out.found) return "ノートが見つかりません（外部で変更・削除された可能性があります）";
        await api.writeNotes(r, item.docPath, serializeNotesFile(out.file), json);
        return null;
      } catch (e) {
        return e === NOTES_CONFLICT ? "保存する直前にノートファイルが外部で変更されました。もう一度お試しください" : errMsg(e);
      } finally {
        void reload();
      }
    },
    [reload],
  );

  /** 開いていない資料の宿題・質問・リスクを完了（回答済み・解消）にする / 戻す。by は完了にした人 */
  const setDoneInFile = useCallback(
    (item: BoardItem, done: boolean, now: string, by?: string) => updateInFile(item, (f) => setNoteDone(f, item.note.id, done, now, by)),
    [updateInFile],
  );

  /** 開いていない資料の暗記のノートに復習の記録を付ける */
  const setReviewInFile = useCallback(
    (item: FolderNote, review: Review) => updateInFile(item, (f) => setNoteReview(f, item.note.id, review)),
    [updateInFile],
  );

  return { board, decisions, allNotes, cards, error, reload, setDoneInFile, setReviewInFile };
}
