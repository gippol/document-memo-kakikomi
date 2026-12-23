import { useCallback, useEffect, useRef, useState } from "react";
import { api, errMsg, NOTES_CONFLICT, type DocEntry, type OrphanNotes } from "../lib/api";
import { CONFIG_FILE, DEFAULT_CONFIG, parseConfig, type FolderConfig, type NoteTemplate } from "../lib/config";
import { AUTO_OPEN_MAX_BYTES, disposeDoc, formatBytes, loadDocument, type LoadedDoc } from "../lib/document";
import type { PageSpan, SlideSpan } from "../lib/dom";
import type { HeadingSpan } from "../lib/place";
import { mergeNotesFiles, NOTES_SUFFIX, parseNotesFile, serializeNotesFile } from "../lib/notesFile";
import { LS_KEYS, lsGet, lsRemove, lsSet } from "../lib/storage";
import { useNotesStore } from "./useNotesStore";

/**
 * フォルダを開いた直後に自動で開く資料を決める。
 * - 前回開いていた資料（lastDoc）だけを対象にし、初めて開くフォルダでは自動オープンしない（一覧から選ぶ）
 * - 前回開いていた資料でも maxBytes を超える大きいファイルは自動オープンをスキップして通知する
 */
export function pickInitialDoc(
  docs: DocEntry[],
  lastDoc: string | null,
  maxBytes = AUTO_OPEN_MAX_BYTES,
): { doc: DocEntry | null; skippedLarge?: DocEntry } {
  if (!lastDoc) return { doc: null };
  const found = docs.find((d) => d.path === lastDoc);
  if (!found) return { doc: null };
  if (typeof found.size === "number" && found.size > maxBytes) {
    return { doc: null, skippedLarge: found };
  }
  return { doc: found };
}

interface Options {
  /** 別の資料を開く直前（選択・下書きなど、資料に結びついた画面の状態を消す） */
  onBeforeOpen(): void;
  /** ノートファイルをディスクへ書き込めたとき */
  onNotesWritten?(path: string, json: string): void;
}

/** 資料一覧の再読み込みが必要な変更か（資料・ノートファイル・拡張子の無いもの＝フォルダ） */
const TREE_CHANGE = /\.(md|markdown|docx|pptx|xlsx|xlsm|xls|pdf|notes\.json)$/i;

/**
 * 開いている資料フォルダと資料、そのノート。
 * - フォルダを開く（前回のフォルダ・資料を復元する）
 * - フォルダ直下の設定ファイルを読む
 * - 外部での変更（資料・ノートファイル・設定ファイル・フォルダ構成）を検知して読み込み直す
 */
export function useWorkspace({ onBeforeOpen, onNotesWritten }: Options) {
  const [root, setRoot] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocEntry[]>([]);
  /** 対応する資料が見つからないノートファイル */
  const [orphans, setOrphans] = useState<OrphanNotes[]>([]);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  /** 読み込み中の資料の相対パス（完了・失敗・切替で null） */
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<LoadedDoc | null>(null);
  /** 描画後の表示テキスト（アンカーの基準。Markdown・Word・PowerPoint） */
  const [docText, setDocText] = useState<string | null>(null);
  /** PowerPoint: 各スライドが表示テキスト上で占める範囲 */
  const [slides, setSlides] = useState<SlideSpan[]>([]);
  /** PDF のページ（PDF のときだけ中身がある） */
  const [pages, setPages] = useState<PageSpan[]>([]);
  /** Word・Markdown の見出しの位置（全体メモの付け先を探すのに使う） */
  const [headings, setHeadings] = useState<HeadingSpan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  /** 全体メモのテンプレート（設定ファイルから。画面に出すので state にも持つ） */
  const [templates, setTemplates] = useState<NoteTemplate[]>(DEFAULT_CONFIG.templates);
  /** 操作の結果のお知らせ（閉じるまで表示） */
  const [notice, setNotice] = useState<string | null>(null);
  /** 最近開いた（許可済みの）フォルダ一覧（新しい順） */
  const [recentFolders, setRecentFolders] = useState<string[]>([]);

  const rootRef = useRef<string | null>(null);
  const pathRef = useRef<string | null>(null);
  const configRef = useRef<FolderConfig>(DEFAULT_CONFIG);
  const onBeforeOpenRef = useRef(onBeforeOpen);
  onBeforeOpenRef.current = onBeforeOpen;
  const onNotesWrittenRef = useRef(onNotesWritten);
  onNotesWrittenRef.current = onNotesWritten;
  const openSeq = useRef(0);
  const folderSeq = useRef(0);
  const configSeq = useRef(0);
  const reloadSeq = useRef(0);
  const recentSeq = useRef(0);
  const pickingRef = useRef(false);
  const docReloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notes = useNotesStore({
    rootRef,
    pathRef,
    onWritten: (path, json) => {
      setDocs((ds) => ds.map((d) => (d.path === path && !d.hasNotes ? { ...d, hasNotes: true } : d)));
      onNotesWrittenRef.current?.(path, json);
    },
  });
  const { loadNotes, flushSave, reset: resetNotes, onExternalChange: onNotesChanged } = notes;

  // ---------- 資料の読み込み ----------

  /** フォルダ直下の .document-memo-kakikomi.json を読む。壊れていても既定値で続行する */
  const loadConfig = useCallback(async (r: string) => {
    const seq = ++configSeq.current;
    let next = DEFAULT_CONFIG;
    let err: string | null = null;
    try {
      const json = await api.readConfig(r);
      const parsed = json === null ? null : parseConfig(json);
      if (parsed) next = parsed.config;
      // 壊れた項目だけ既定値にしている
      if (parsed?.errors.length) {
        err = `設定ファイル ${CONFIG_FILE}: ${parsed.errors.join(" / ")}（その項目は既定の設定にしています）`;
      }
    } catch (e) {
      err = `設定ファイル ${CONFIG_FILE}: ${errMsg(e)}（既定の設定で表示しています）`;
    }
    if (seq !== configSeq.current || rootRef.current !== r) return;
    setConfigError(err);
    configRef.current = next;
    setTemplates(next.templates);
  }, []);

  const docOptions = () => ({ docxHeadings: configRef.current.docxHeadings });

  const openDoc = useCallback(
    async (path: string) => {
      const r = rootRef.current;
      if (!r) return;
      const seq = ++openSeq.current;
      ++reloadSeq.current;
      if (docReloadTimer.current) {
        clearTimeout(docReloadTimer.current);
        docReloadTimer.current = null;
      }
      setLoadingPath(path);
      try {
        await flushSave();
        if (seq !== openSeq.current || rootRef.current !== r) return;
        onBeforeOpenRef.current();
        const content = await loadDocument(r, path, docOptions());
        if (seq !== openSeq.current || rootRef.current !== r) {
          disposeDoc(content);
          return;
        }
        // 読み込み中に前の資料へ編集が入った場合に備えて切り替え直前にも書き出す
        await flushSave();
        if (seq !== openSeq.current || rootRef.current !== r) {
          disposeDoc(content);
          return;
        }
        // 前の資料の表示テキストで新しい資料のアンカーを解決しないよう、描画し終えるまで空にする
        // （Viewer は資料ごとに作り直すので、描画し終えると必ず onTextReady が呼ばれる）
        if (pathRef.current !== path) {
          setDocText(null);
          setSlides([]);
          setPages([]);
          setHeadings([]);
        }
        // 新しい資料のノートを読み終わるまで、前の資料のノートが紐付かないようにする
        resetNotes(false);
        pathRef.current = path;
        setCurrentPath(path);
        setDoc(content);
        await loadNotes(r, path);
        if (seq !== openSeq.current || rootRef.current !== r) return;
        setError(null);
        lsSet(LS_KEYS.lastDoc(r), path);
      } catch (e) {
        if (seq === openSeq.current && rootRef.current === r) setError(errMsg(e));
      } finally {
        if (seq === openSeq.current && rootRef.current === r) setLoadingPath(null);
      }
    },
    [flushSave, loadNotes, resetNotes],
  );

  const refreshDocs = useCallback(async () => {
    const r = rootRef.current;
    if (!r) return;
    try {
      const list = await api.listDocuments(r);
      if (rootRef.current !== r) return;
      setDocs(list.docs);
      setOrphans(list.orphans);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  const refreshRecentFolders = useCallback(async () => {
    const seq = ++recentSeq.current;
    try {
      const list = await api.listAllowedFolders();
      if (seq === recentSeq.current) setRecentFolders(list);
    } catch {
      /* 履歴が読めなくてもフォルダ選択ダイアログからは開ける */
    }
  }, []);

  const removeRecentFolder = useCallback(async (target: string) => {
    const seq = ++recentSeq.current;
    try {
      const next = await api.removeAllowedFolder(target);
      if (seq === recentSeq.current) setRecentFolders(next);
      // 履歴から外したフォルダが次回起動時に自動オープンされてエラーにならないよう掃除する
      if (lsGet(LS_KEYS.lastRoot) === target) lsRemove(LS_KEYS.lastRoot);
      lsRemove(LS_KEYS.lastDoc(target));
      setError((prev) => (prev && prev.includes(target) ? null : prev));
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  const openFolder = useCallback(
    async (r: string) => {
      const fSeq = ++folderSeq.current;
      ++openSeq.current;
      ++reloadSeq.current;
      setLoadingPath(null);
      if (docReloadTimer.current) {
        clearTimeout(docReloadTimer.current);
        docReloadTimer.current = null;
      }
      await flushSave();
      if (fSeq !== folderSeq.current) return;
      try {
        // バックエンドにフォルダを登録してから読む（登録したフォルダ以外は読み書きできない）
        await api.openFolder(r);
        if (fSeq !== folderSeq.current) return;
        void refreshRecentFolders();
        const list = await api.listDocuments(r);
        if (fSeq !== folderSeq.current) return;
        rootRef.current = r;
        pathRef.current = null;
        onBeforeOpenRef.current();
        setRoot(r);
        setDocs(list.docs);
        setOrphans(list.orphans);
        setCurrentPath(null);
        setDoc(null);
        setDocText(null);
        setSlides([]);
        setPages([]);
        setHeadings([]);
        resetNotes(true);
        setError(null);
        lsSet(LS_KEYS.lastRoot, r);
        const last = lsGet(LS_KEYS.lastDoc(r));
        const { doc: initial, skippedLarge } = pickInitialDoc(list.docs, last);
        const notices: string[] = [];
        if (list.truncated) {
          notices.push("フォルダ内のファイル数が多すぎるか階層が深いため、一部の資料のみ表示しています");
        }
        if (skippedLarge) {
          notices.push(
            `前回の資料「${skippedLarge.path}」はサイズが大きいため（${formatBytes(skippedLarge.size!)}）自動表示をスキップしました。左の一覧からクリックすると開けます`,
          );
        }
        setNotice(notices.length > 0 ? notices.join(" / ") : null);
        await loadConfig(r);
        if (fSeq !== folderSeq.current) return;
        if (initial) await openDoc(initial.path);
      } catch (e) {
        if (fSeq === folderSeq.current) setError(errMsg(e));
      }
    },
    [flushSave, openDoc, loadConfig, resetNotes, refreshRecentFolders],
  );

  /**
   * 孤立したノートファイル（from: 元の資料のパス）を資料 to に付け替える。
   * to に既にノートがあれば統合する。to へ書き込めてから元のファイルを消す
   * （どちらも読んだときの内容から外部で変更されていたら中止する）。
   */
  const relinkNotes = useCallback(
    async (from: string, to: string) => {
      const r = rootRef.current;
      if (!r) return;
      await flushSave();
      let wrote = false;
      try {
        const fromJson = await api.readNotes(r, from);
        if (fromJson === null) throw new Error(`${from}${NOTES_SUFFIX} が見つかりません`);
        const toJson = await api.readNotes(r, to);
        let source, target;
        try {
          source = parseNotesFile(fromJson, from);
          target = toJson === null ? null : parseNotesFile(toJson, to);
        } catch (e) {
          throw new Error(`ノートファイルを読み込めないため付け替えできません（${errMsg(e)}）`);
        }
        const merged = mergeNotesFiles(target, source, to);
        await api.writeNotes(r, to, serializeNotesFile(merged), toJson);
        wrote = true;
        await api.deleteOrphanNotes(r, from, fromJson);
        const count = source.notes.length + source.invalid.length;
        setNotice(`${from} のノート ${count}件を ${to} に${target ? "統合" : "付け替え"}しました`);
      } catch (e) {
        const msg =
          e === NOTES_CONFLICT
            ? "付け替えの途中でノートファイルが外部で変更されました。一覧を更新したので、もう一度お試しください"
            : errMsg(e);
        setNotice(
          wrote
            ? `${to} へのノートの書き込みは完了しましたが、元の ${from}${NOTES_SUFFIX} を削除できませんでした: ${msg}`
            : `ノートの付け替えに失敗しました: ${msg}`,
        );
      }
      await refreshDocs();
      if (wrote && rootRef.current === r && pathRef.current === to) await loadNotes(r, to);
    },
    [flushSave, refreshDocs, loadNotes],
  );

  const pickFolder = async () => {
    if (pickingRef.current) return;
    pickingRef.current = true;
    try {
      const r = await api.pickFolder();
      if (!r) return;
      void refreshRecentFolders();
      await openFolder(r);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      pickingRef.current = false;
    }
  };

  // 前回開いていたフォルダと最近開いたフォルダ一覧を読み込む
  useEffect(() => {
    void refreshRecentFolders();
    const last = lsGet(LS_KEYS.lastRoot);
    if (last) void openFolder(last);
    // 起動時に 1 回だけ（openFolder が作り直されても開き直さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Viewer が描画し終えた表示テキストを受け取る */
  const onTextReady = useCallback((text: string, spans: SlideSpan[], ps: PageSpan[], hs: HeadingSpan[]) => {
    setSlides(spans);
    setPages(ps);
    setHeadings(hs);
    setDocText(text);
  }, []);

  // ---------- 外部での変更検知 ----------

  // PDF のページ画像（blob URL）と pdf.js の文書、PowerPoint の画像（blob URL）は、表示しなくなったら解放する
  // （StrictMode で effect が 2 回走っても、表示中のものは解放しない）
  const shownDoc = useRef<LoadedDoc | null>(null);
  useEffect(() => {
    const prev = shownDoc.current;
    shownDoc.current = doc;
    if (prev && prev !== doc) disposeDoc(prev);
  }, [doc]);

  const handleFsChange = useRef<(paths: string[]) => void>(() => {});
  const treeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  handleFsChange.current = (paths: string[]) => {
    const r = rootRef.current;
    const cur = pathRef.current;
    if (!r) return;

    if (paths.some((p) => TREE_CHANGE.test(p) || !/\.[^/]+$/.test(p))) {
      if (treeTimer.current) clearTimeout(treeTimer.current);
      treeTimer.current = setTimeout(() => void refreshDocs(), 300);
    }
    if (!cur) return;

    const configChanged = paths.includes(CONFIG_FILE);
    if (paths.includes(cur) || configChanged) {
      if (docReloadTimer.current) clearTimeout(docReloadTimer.current);
      const rSeq = ++reloadSeq.current;
      docReloadTimer.current = setTimeout(() => {
        docReloadTimer.current = null;
        if (rSeq !== reloadSeq.current || rootRef.current !== r || pathRef.current !== cur) return;
        (configChanged ? loadConfig(r) : Promise.resolve())
          .then(() => {
            if (rSeq !== reloadSeq.current || rootRef.current !== r || pathRef.current !== cur) return null;
            return loadDocument(r, cur, docOptions());
          })
          .then((c) => {
            if (!c) return;
            if (rSeq !== reloadSeq.current || rootRef.current !== r || pathRef.current !== cur) {
              disposeDoc(c);
              return;
            }
            // 表示内容が同じなら再描画しない（Word は見出し設定の変更でハッシュは同じでも HTML が変わる）
            // PDF は文字が同じでも図が変わることがあるので、バイト列から作ったキャッシュのキーも比べる
            // PowerPoint の HTML は画像の blob URL が読み込むたびに変わるので、画像の名前に置き換えたもので比べる
            const view = (d: LoadedDoc) =>
              d.kind === "markdown"
                ? d.content
                : d.kind === "xlsx"
                  ? d.sha256
                  : d.kind === "pdf"
                    ? `${d.cacheKey}\n${d.html}`
                    : d.viewKey;
            setDoc((prev) => {
              if (prev && prev.sha256 === c.sha256 && view(prev) === view(c)) {
                disposeDoc(c);
                return prev;
              }
              return c;
            });
            setError(null);
          })
          .catch((e) => {
            if (rSeq !== reloadSeq.current || rootRef.current !== r || pathRef.current !== cur) return;
            setError(
              `資料「${cur}」を読み込めません: ${errMsg(e)}（移動・削除された可能性があります。リネーム・移動した場合は、一覧の「孤立したノート」から新しい資料へノートを付け替えられます）`,
            );
          });
      }, 200);
    }
    if (paths.includes(cur + NOTES_SUFFIX)) onNotesChanged(r, cur);
  };

  useEffect(() => {
    const un = api.onFsChanged((paths) => handleFsChange.current(paths));
    return () => {
      if (treeTimer.current) clearTimeout(treeTimer.current);
      if (docReloadTimer.current) clearTimeout(docReloadTimer.current);
      void un.then((f) => f());
    };
  }, []);

  return {
    root,
    rootRef,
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
    dismissNotice: () => setNotice(null),
    relinkNotes,
    notes,
    openFolder,
    openDoc,
    pickFolder,
    recentFolders,
    removeRecentFolder,
    onTextReady,
  };
}
