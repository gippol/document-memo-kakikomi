import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { collectBoard, dueAlert, dueAlertMessage, type NotesFileEntry } from "../lib/board";
import { NOTES_SUFFIX, type NotesFile } from "../lib/notesFile";

function upsertEntry(entries: NotesFileEntry[], path: string, json: string): NotesFileEntry[] {
  const idx = entries.findIndex((e) => e.path === path);
  if (idx === -1) return [...entries, { path, json, docExists: true }];
  const next = entries.slice();
  next[idx] = { ...next[idx], json };
  return next;
}

/**
 * 期限前の通知（期限切れ・今日・明日が期限の宿題・質問・リスクの件数）。
 * 開いている資料のノート変更・ボードでの完了操作・外部でのノート変更に連動して再集計し、
 * 0 件になれば自動で閉じる。利用者が「閉じる」を押した場合はフォルダを切り替えるまで非表示にする。
 */
export function useDueNotice(
  root: string | null,
  currentPath: string | null = null,
  notesFile: NotesFile | null = null,
) {
  const [entries, setEntries] = useState<NotesFileEntry[] | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const rootRef = useRef(root);
  rootRef.current = root;
  const dismissedRef = useRef(dismissed);
  dismissedRef.current = dismissed;
  const entriesLoadedRef = useRef(false);
  const reqSeq = useRef(0);
  /** listAllNotes の通信中に書き込まれた内容を保持し、古い取得結果で上書きされるのを防ぐ */
  const inFlightSeq = useRef(0);
  const syncedDuringReq = useRef(new Map<string, string>());

  const refresh = useCallback(async () => {
    const r = rootRef.current;
    if (!r || dismissedRef.current) return;
    const seq = ++reqSeq.current;
    inFlightSeq.current = seq;
    syncedDuringReq.current.clear();
    try {
      const list = await api.listAllNotes(r);
      if (seq !== reqSeq.current || rootRef.current !== r) return;
      let merged = list;
      for (const [path, json] of syncedDuringReq.current) {
        merged = upsertEntry(merged, path, json);
      }
      syncedDuringReq.current.clear();
      inFlightSeq.current = 0;
      entriesLoadedRef.current = true;
      setEntries(merged);
    } catch {
      if (inFlightSeq.current === seq) {
        inFlightSeq.current = 0;
        syncedDuringReq.current.clear();
      }
      /* 通知だけなので、読めなくても何もしない */
    }
  }, []);

  useEffect(() => {
    ++reqSeq.current;
    inFlightSeq.current = 0;
    syncedDuringReq.current.clear();
    entriesLoadedRef.current = false;
    setEntries(null);
    setDismissed(false);
    dismissedRef.current = false;
    if (!root) return;
    void refresh();
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const un = api.onFsChanged((paths) => {
      if (!alive || dismissedRef.current || !paths.some((p) => p.endsWith(NOTES_SUFFIX))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (alive && !dismissedRef.current) void refresh();
      }, 300);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, [root, refresh]);

  /** ノートファイルを書き込んだ直後に、キャッシュ済みの該当エントリを即時同期する */
  const syncEntry = useCallback(
    (path: string, json: string) => {
      if (!rootRef.current || dismissedRef.current) return;
      if (inFlightSeq.current !== 0) {
        syncedDuringReq.current.set(path, json);
      }
      if (!entriesLoadedRef.current) {
        if (inFlightSeq.current === 0) void refresh();
        return;
      }
      setEntries((prev) => (prev ? upsertEntry(prev, path, json) : prev));
    },
    [refresh],
  );

  const current = useMemo(
    () => (currentPath && notesFile ? { path: currentPath, file: notesFile } : null),
    [currentPath, notesFile],
  );

  const notice = useMemo(() => {
    if (dismissed || !entries) return null;
    return dueAlertMessage(dueAlert(collectBoard(entries, current).items, new Date()));
  }, [dismissed, entries, current]);

  const dismiss = useCallback(() => {
    dismissedRef.current = true;
    setDismissed(true);
  }, []);

  return { notice, dismiss, refresh, syncEntry };
}
