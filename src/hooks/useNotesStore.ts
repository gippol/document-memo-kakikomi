import { useCallback, useRef, useState, type RefObject } from "react";
import { api, errMsg, NOTES_CONFLICT } from "../lib/api";
import { emptyNotesFile, NOTES_SUFFIX, parseNotesFile, serializeNotesFile, type NotesFile } from "../lib/notesFile";

export type SaveState = "none" | "pending" | "saving" | "saved" | "error";

interface PendingSave {
  root: string;
  path: string;
  json: string;
}

const SAVE_DELAY = 500;
const fileKey = (root: string, path: string) => `${root}\0${path}`;

/** 退避ファイル名に付ける日時（例: 20261117-041300） */
function backupTag(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

interface Options {
  /** いま開いているフォルダ・資料（非同期処理の完了時に「まだ同じ資料か」を確かめるのに使う） */
  rootRef: RefObject<string | null>;
  pathRef: RefObject<string | null>;
  /** ノートファイルを書き込めたとき */
  onWritten(path: string, json: string): void;
}

/**
 * 開いている資料のノートファイルの読み込みと保存。
 * - 編集は少し待ってからまとめて保存する（資料を切り替える・ウィンドウを閉じるときは即座に書き出す）
 * - 保存時に外部（git pull・同期フォルダなど）での変更を検出したら上書きせず、編集を退避して読み込み直す
 * - 壊れたファイルは上書きしないよう編集をロックする
 */
export function useNotesStore({ rootRef, pathRef, onWritten }: Options) {
  const [notesFile, setNotesFile] = useState<NotesFile | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [notesLoading, setNotesLoading] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("none");
  const [saveError, setSaveError] = useState<string | null>(null);
  /** ノートファイルの保存が外部の変更と競合したときの通知（閉じるまで表示） */
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  const notesRef = useRef<NotesFile | null>(null);
  const notesErrorRef = useRef<string | null>(null);
  const notesLoadingRef = useRef(false);
  const saveErrorRef = useRef<string | null>(null);
  const conflictNoticeRef = useRef<string | null>(null);
  /** 資料ごとに、ディスク上にあるはずのノートファイルの内容（最後に読んだ／書いたもの。null はファイルが無い） */
  const lastWritten = useRef(new Map<string, string | null>());
  const pendingSave = useRef<PendingSave | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** すべてのファイル書き込みを直列化するキュー */
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  const loadSeq = useRef(0);
  const onWrittenRef = useRef(onWritten);
  onWrittenRef.current = onWritten;

  const setErrorState = useCallback((err: string | null) => {
    notesErrorRef.current = err;
    setNotesError(err);
  }, []);

  const setLoadingState = useCallback((loading: boolean) => {
    notesLoadingRef.current = loading;
    setNotesLoading(loading);
  }, []);

  const setSaveErrorState = useCallback((err: string | null) => {
    saveErrorRef.current = err;
    setSaveError(err);
  }, []);

  const setConflictNoticeState = useCallback((msg: string | null) => {
    conflictNoticeRef.current = msg;
    setConflictNotice(msg);
  }, []);

  // ---------- 読み込み ----------

  const applyLoaded = useCallback(
    (r: string, path: string, json: string | null) => {
      lastWritten.current.set(fileKey(r, path), json);
      setSaveErrorState(null);
      if (json === null) {
        notesRef.current = null;
        setNotesFile(null);
        setErrorState(null);
        setSaveState("none");
        return;
      }
      try {
        const parsed = parseNotesFile(json, path);
        notesRef.current = parsed;
        setNotesFile(parsed);
        setErrorState(null);
        setSaveState("saved");
      } catch (e) {
        // 壊れたファイルを上書きしないよう、編集をロックする
        notesRef.current = null;
        setNotesFile(null);
        setErrorState(`${path}${NOTES_SUFFIX} を読み込めません: ${errMsg(e)}（上書き防止のため編集をロックしています）`);
        setSaveState("error");
      }
    },
    [setErrorState, setSaveErrorState],
  );

  const loadNotes = useCallback(
    async (r: string, path: string) => {
      const seq = ++loadSeq.current;
      setLoadingState(true);
      try {
        const json = await api.readNotes(r, path);
        if (seq !== loadSeq.current || rootRef.current !== r || pathRef.current !== path) return;
        applyLoaded(r, path, json);
      } catch (e) {
        if (seq !== loadSeq.current || rootRef.current !== r || pathRef.current !== path) return;
        // 読めないファイルを空ノートで上書きしないよう、編集をロックする
        notesRef.current = null;
        setNotesFile(null);
        setErrorState(`${path}${NOTES_SUFFIX} を読み込めません: ${errMsg(e)}（上書き防止のため編集をロックしています）`);
        setSaveErrorState(null);
        setSaveState("error");
      } finally {
        if (seq === loadSeq.current) setLoadingState(false);
      }
    },
    [applyLoaded, rootRef, pathRef, setErrorState, setLoadingState, setSaveErrorState],
  );

  /** フォルダを開き直したとき・別資料へ切り替える前に、開いている資料のノート状態を戻す */
  const reset = useCallback(
    (clearFolder = true) => {
      ++loadSeq.current;
      notesRef.current = null;
      setNotesFile(null);
      setErrorState(null);
      setLoadingState(false);
      setSaveState("none");
      setSaveErrorState(null);
      if (clearFolder) {
        lastWritten.current.clear();
        setConflictNoticeState(null);
      }
    },
    [setErrorState, setLoadingState, setSaveErrorState, setConflictNoticeState],
  );

  /** ノートファイルが外部で変更された通知を受けたとき。自分の書き込み・未保存の編集があるときは読み込み直さない */
  const onExternalChange = useCallback(
    (r: string, path: string) => {
      if (pendingSave.current || inFlight.current > 0) return;
      const seq = loadSeq.current;
      void api
        .readNotes(r, path)
        .then((json) => {
          if (seq !== loadSeq.current || rootRef.current !== r || pathRef.current !== path) return;
          if (pendingSave.current || inFlight.current > 0) return;
          const k = fileKey(r, path);
          if (lastWritten.current.has(k) && json === lastWritten.current.get(k)) return; // 自分の書き込み
          applyLoaded(r, path, json);
        })
        .catch(() => {
          /* 読めなければ次の変更通知を待つ */
        });
    },
    [applyLoaded, rootRef, pathRef],
  );

  // ---------- 保存 ----------

  /**
   * 保存しようとしたら外部でノートファイルが変更されていた。
   * 外部の変更を上書きしないよう、こちらの編集は別ファイルに退避し、外部の内容を読み込み直す。
   */
  const resolveConflict = useCallback(
    async (p: PendingSave) => {
      // まだ書いていない、より新しい編集があればそれを退避する（読み込み直した内容を上書きさせない）
      let json = p.json;
      const later = pendingSave.current;
      if (later && later.root === p.root && later.path === p.path) {
        json = later.json;
        pendingSave.current = null;
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const isCurrent = () => rootRef.current === p.root && pathRef.current === p.path;
      let backup: string;
      try {
        backup = await api.writeNotesBackup(p.root, p.path, backupTag(new Date()), json);
      } catch (e) {
        // 退避できなかった編集は画面上に残す（読み込み直さない）
        if (isCurrent()) {
          setSaveState("error");
          setSaveErrorState(`ノートファイルが外部で変更されていたため保存を中止しましたが、編集の退避にも失敗しました: ${errMsg(e)}`);
        }
        return;
      }
      setConflictNoticeState(
        `${p.path}${NOTES_SUFFIX} が外部で変更されていたため上書きしませんでした。こちらの編集は ${backup} に退避し、外部の内容を読み込み直しました`,
      );
      if (isCurrent()) {
        setSaveErrorState(null);
        await loadNotes(p.root, p.path);
      }
    },
    [loadNotes, rootRef, pathRef, setSaveErrorState, setConflictNoticeState],
  );

  const writeNow = useCallback(
    (p: PendingSave): Promise<void> => {
      if (pendingSave.current === p) pendingSave.current = null;
      inFlight.current += 1;
      const job = writeQueue.current
        .then(async () => {
          const isCurrent = () => rootRef.current === p.root && pathRef.current === p.path;
          if (isCurrent()) setSaveState("saving");
          const k = fileKey(p.root, p.path);
          const expected = lastWritten.current.get(k) ?? null;
          // 自分の書き込みによる変更通知を無視できるよう、先に記録しておく
          lastWritten.current.set(k, p.json);
          try {
            await api.writeNotes(p.root, p.path, p.json, expected);
            if (isCurrent()) {
              setSaveState(pendingSave.current ? "pending" : "saved");
              setSaveErrorState(null);
            }
            onWrittenRef.current(p.path, p.json);
          } catch (e) {
            lastWritten.current.set(k, expected);
            if (e === NOTES_CONFLICT) {
              await resolveConflict(p);
              return;
            }
            if (isCurrent()) {
              setSaveState("error");
              setSaveErrorState(errMsg(e));
            }
          }
        })
        .finally(() => {
          inFlight.current -= 1;
        });
      writeQueue.current = job;
      return job;
    },
    [resolveConflict, rootRef, pathRef, setSaveErrorState],
  );

  /** 未保存の編集と実行中の書き込みをすべて完了させる */
  const flushSave = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const p = pendingSave.current;
    if (p) await writeNow(p);
    else await writeQueue.current;
  }, [writeNow]);

  const commitNotes = useCallback(
    (next: NotesFile) => {
      const r = rootRef.current;
      const path = pathRef.current;
      if (!r || !path) return;
      // 前の資料の未保存編集が残っていれば破棄せずに先に書き出す
      const prev = pendingSave.current;
      if (prev && (prev.root !== r || prev.path !== path)) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        saveTimer.current = null;
        void writeNow(prev);
      }
      notesRef.current = next;
      setNotesFile(next);
      const p: PendingSave = { root: r, path, json: serializeNotesFile(next) };
      pendingSave.current = p;
      setSaveState("pending");
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        void writeNow(p);
      }, SAVE_DELAY);
    },
    [writeNow, rootRef, pathRef],
  );

  /** ノートを編集する（ノートファイルがまだ無ければ作る）。読めない・読み込み中のときは何もしない */
  const updateNotes = useCallback(
    (fn: (f: NotesFile) => NotesFile): boolean => {
      const path = pathRef.current;
      if (!path || notesErrorRef.current || notesLoadingRef.current) return false;
      commitNotes(fn(notesRef.current ?? emptyNotesFile(path)));
      return true;
    },
    [commitNotes, pathRef],
  );

  return {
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
    dismissConflict: () => setConflictNoticeState(null),
    loadNotes,
    reset,
    onExternalChange,
    flushSave,
    updateNotes,
  };
}

export type NotesStore = ReturnType<typeof useNotesStore>;
