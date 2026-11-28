import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errMsg, NOTES_CONFLICT } from "../lib/api";
import { collectBoard, setNoteDone, type BoardItem, type NotesFileEntry } from "../lib/board";
import { collectDecisions } from "../lib/ledger";
import { NOTES_SUFFIX, parseNotesFile, serializeNotesFile, type NotesFile } from "../lib/notesFile";

/**
 * フォルダ全体のノート（宿題・質問ボードと決定事項の台帳）のデータ。
 * 開いている間だけノートファイルを読み、外部でノートファイルが変わったら読み直す。
 * 開いている資料のノートは、未保存の編集を含むメモリ上のものを使う。
 */
export function useFolderNotes(root: string | null, open: boolean, currentPath: string | null, notesFile: NotesFile | null) {
  const [entries, setEntries] = useState<NotesFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef(root);
  rootRef.current = root;

  const reload = useCallback(async () => {
    const r = rootRef.current;
    if (!r) return;
    try {
      const list = await api.listAllNotes(r);
      if (rootRef.current !== r) return;
      setEntries(list);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setEntries(null);
      return;
    }
    void reload();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const un = api.onFsChanged((paths) => {
      if (!paths.some((p) => p.endsWith(NOTES_SUFFIX))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void reload(), 300);
    });
    return () => {
      if (timer) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, [open, root, reload]);

  const current = useMemo(() => (currentPath && notesFile ? { path: currentPath, file: notesFile } : null), [currentPath, notesFile]);
  const board = useMemo(() => (entries ? collectBoard(entries, current) : null), [entries, current]);
  const decisions = useMemo(() => (entries ? collectDecisions(entries, current) : null), [entries, current]);

  /**
   * 開いていない資料の宿題・質問・リスクを完了（回答済み・解消）にする / 戻す。by は完了にした人。
   * ノートファイルを読み直して、そのノートだけ変えて書き込む（読んでから書くまでに外部で変更されていたら書き込まない）。
   * 失敗したら理由を返す。終わったら一覧を読み直す
   */
  const setDoneInFile = useCallback(async (item: BoardItem, done: boolean, now: string, by?: string): Promise<string | null> => {
    const r = rootRef.current;
    if (!r) return null;
    try {
      const json = await api.readNotes(r, item.docPath);
      if (json === null) return `${item.docPath}${NOTES_SUFFIX} が見つかりません`;
      const out = setNoteDone(parseNotesFile(json, item.docPath), item.note.id, done, now, by);
      if (!out.found) return "ノートが見つかりません（外部で変更・削除された可能性があります）";
      await api.writeNotes(r, item.docPath, serializeNotesFile(out.file), json);
      return null;
    } catch (e) {
      return e === NOTES_CONFLICT ? "保存する直前にノートファイルが外部で変更されました。もう一度お試しください" : errMsg(e);
    } finally {
      void reload();
    }
  }, [reload]);

  return { board, decisions, error, reload, setDoneInFile };
}
