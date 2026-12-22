import { useEffect, useMemo, useRef, useState } from "react";
import { useModalDialog } from "../hooks/useModalDialog";
import { api, copyText, errMsg } from "../lib/api";
import { buildMinutes, minutesFileName } from "../lib/minutes";
import { buildStudyNote, studyNoteFileName } from "../lib/studyNote";
import { formatDate } from "../lib/noteMeta";
import { inSession, listSessions } from "../lib/session";
import type { NoteView } from "./NotesPanel";
import { SessionSelect } from "./SessionSelect";

/** minutes: 議事録 / study: 勉強用のまとめノート */
export type ExportMode = "minutes" | "study";

const TITLE: Record<ExportMode, string> = { minutes: "議事録の書き出し", study: "まとめノートの書き出し" };

interface Props {
  root: string;
  docPath: string;
  views: NoteView[];
  /** 最初に選んでおく会議の回（ノート一覧で選んでいる回。null はすべての回） */
  session: string | null;
  mode: ExportMode;
  onClose(): void;
}

/**
 * ノートから作った議事録（またはまとめノート）の Markdown を表示し、クリップボードへのコピーと .md での保存をする。
 * 表示した Markdown はその場で手直ししてからコピー・保存できる。
 */
export function MinutesDialog({ root, docPath, views, session: initialSession, mode, onClose }: Props) {
  const [includeQuotes, setIncludeQuotes] = useState(true);
  const [blanks, setBlanks] = useState(false);
  // 開いている間に資料・ノートが再読込されても手直しが消えないよう、開いた時点のノートで作る
  const [snapshot] = useState(views);
  const sessions = useMemo(() => listSessions(snapshot.map((v) => v.note)), [snapshot]);
  const [session, setSession] = useState(initialSession);
  // ある回だけを書き出すときは、議事録の日付・ファイル名をその回の日にする
  const meetingDate = session ?? formatDate(new Date());
  const generated = useMemo(() => {
    const picked = snapshot.filter((v) => inSession(v.note, session));
    const opts = { docPath, today: new Date(), includeQuotes, meetingDate: session ?? undefined };
    return mode === "study" ? buildStudyNote(picked, { ...opts, blanks }) : buildMinutes(picked, opts);
  }, [snapshot, session, docPath, includeQuotes, blanks, mode]);
  const [text, setText] = useState(generated);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const edited = text !== generated;

  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 設定を変えたら作り直す（手直しは破棄される）
  useEffect(() => setText(generated), [generated]);

  useModalDialog({ containerRef: dialogRef, onClose, initialFocusRef: textareaRef });

  const copy = async () => {
    try {
      await copyText(text);
      setStatus({ ok: true, msg: "クリップボードにコピーしました" });
    } catch (e) {
      setStatus({ ok: false, msg: errMsg(e) });
    }
  };

  const save = async () => {
    try {
      const fileName = mode === "study" ? studyNoteFileName(docPath, meetingDate) : minutesFileName(docPath, meetingDate);
      const path = await api.saveMinutes(root, docPath, fileName, text, mode);
      if (path) setStatus({ ok: true, msg: `保存しました: ${path}` });
    } catch (e) {
      setStatus({ ok: false, msg: errMsg(e) });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={TITLE[mode]}
        className="flex h-full max-h-[48rem] w-full max-w-4xl flex-col border border-line bg-bg outline-none"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-2 py-1">
          <span className="text-bright">{TITLE[mode]}</span>
          {(sessions.length >= 2 || session !== null) && (
            <SessionSelect sessions={sessions} value={session} onChange={setSession} total={snapshot.length} />
          )}
          <label className="flex items-center gap-1 text-dim">
            <input
              type="checkbox"
              checked={includeQuotes}
              // 穴埋めでは答えが見えないよう引用を出さない
              disabled={mode === "study" && blanks}
              onChange={(e) => setIncludeQuotes(e.target.checked)}
            />
            資料の引用を含める
          </label>
          {mode === "study" && (
            <label className="flex items-center gap-1 text-dim" title="覚えることを（　　　）にして、答えを最後にまとめます">
              <input type="checkbox" checked={blanks} onChange={(e) => setBlanks(e.target.checked)} />
              覚えることを穴埋めにする
            </label>
          )}
          {edited && (
            <button onClick={() => setText(generated)} className="btn" title="手直しを破棄して作り直します">
              作り直す
            </button>
          )}
          <button onClick={onClose} className="btn ml-auto">
            閉じる
          </button>
        </div>
        <textarea
          ref={textareaRef}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          className="flex-1 resize-none bg-bg p-2 font-mono text-bright caret-bright outline-none"
        />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-2 py-1">
          <span className={`min-w-0 flex-1 truncate ${status ? (status.ok ? "text-fg" : "text-warn") : "text-dim"}`} title={status?.msg}>
            {status?.msg ?? "そのまま手直しできます。Esc: 閉じる"}
          </span>
          <button onClick={copy} className="btn">
            クリップボードにコピー
          </button>
          <button onClick={save} className="btn">
            .md で保存
          </button>
        </div>
      </div>
    </div>
  );
}
