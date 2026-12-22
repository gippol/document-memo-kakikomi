import { useEffect, useMemo, useRef, useState } from "react";
import { useModalDialog } from "../hooks/useModalDialog";
import type { FolderNote, FolderNotes } from "../lib/board";
import { formatDate } from "../lib/noteMeta";
import { cardOf, isDueCard, nextReview, type Review } from "../lib/review";
import { MathText } from "./MathText";

/** 復習の範囲。doc: 開いている資料だけ / folder: フォルダ全体 */
export type ReviewScope = "doc" | "folder";

interface Props {
  /** フォルダ内の暗記のノート（読み込み中は null） */
  cards: FolderNotes<FolderNote> | null;
  error: string | null;
  /** 開いている資料（無ければフォルダ全体だけ） */
  currentPath: string | null;
  /** 復習の記録を書く。失敗したらエラーの文を返す */
  onGrade(item: FolderNote, review: Review): Promise<string | null>;
  onJump(item: FolderNote): void;
  onClose(): void;
}

const keyOf = (i: FolderNote) => `${i.docPath}\n${i.note.id}`;

/** 次に出す日が早い順（一度も復習していないカードは今日）。同じ日なら資料・書いた順 */
function byDue(a: FolderNote, b: FolderNote, today: string): number {
  const da = a.note.review?.due ?? today;
  const db = b.note.review?.due ?? today;
  if (da !== db) return da < db ? -1 : 1;
  if (a.docPath !== b.docPath) return a.docPath < b.docPath ? -1 : 1;
  return a.note.createdAt < b.note.createdAt ? -1 : a.note.createdAt > b.note.createdAt ? 1 : 0;
}

/** いちばん早く次に出すカードの日（今日の分が無いときに見せる） */
function nextDue(items: FolderNote[]): string | null {
  const dues = items.map((i) => i.note.review?.due).filter((d): d is string => !!d);
  return dues.length ? dues.reduce((a, b) => (a < b ? a : b)) : null;
}

/**
 * 一問一答カード（復習）のダイアログ。
 * 今日出すカード（暗記のノート）を 1 枚ずつ、問題 → 答えの順に見せ、「覚えた / まだ」で次に出す日を決める。
 * 「まだ」のカードは今日の列の最後に回して、もう一度出す。
 * キー: Space / Enter で答えを見る、1 でまだ、2 で覚えた、Esc で閉じる
 */
export function ReviewDialog({ cards, error, currentPath, onGrade, onJump, onClose }: Props) {
  // 日付が変わっても開いている間は同じ日で数える
  const [today] = useState(() => new Date());
  const todayStr = formatDate(today);
  const [scope, setScope] = useState<ReviewScope>(currentPath ? "doc" : "folder");
  /** 今日の列（カードのキー）。範囲を決めて最初に読み込めたときに作る */
  const [queue, setQueue] = useState<string[] | null>(null);
  const [total, setTotal] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [score, setScore] = useState({ ok: 0, again: 0 });
  const [status, setStatus] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /**
   * この画面で付けた記録（カードのキー → 記録）。書き込んだ後の読み直しが終わる前に同じカードをもう一度答えても、
   * 古い記録から次の日を計算しないようにする
   */
  const known = useRef(new Map<string, Review>());
  /** 書き込みを 1 つずつ順に行う（同じノートファイルへの書き込みが重なると、後のほうが外部の変更とみなされて失敗する） */
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  /** 範囲切り替え世代（切替前に始まった書き込みのロールバックが新しい範囲の state を壊さないようにする） */
  const scopeGen = useRef(0);

  const inScope = useMemo(
    () => (cards?.items ?? []).filter((i) => scope === "folder" || i.docPath === currentPath),
    [cards, scope, currentPath],
  );
  const byKey = useMemo(() => new Map(inScope.map((i) => [keyOf(i), i])), [inScope]);

  // 範囲を変えたら今日の列を作り直す
  useEffect(() => {
    scopeGen.current += 1;
    setQueue(null);
    known.current.clear();
    setRevealed(false);
    setScore({ ok: 0, again: 0 });
    setStatus(null);
  }, [scope]);

  useEffect(() => {
    if (queue !== null || !cards) return;
    const due = inScope.filter((i) => isDueCard(i.note, today)).sort((a, b) => byDue(a, b, todayStr));
    setQueue(due.map(keyOf));
    setTotal(due.length);
  }, [queue, cards, inScope, today, todayStr]);

  // 復習中に削除されたカードは飛ばす
  const live = useMemo(() => (queue ?? []).filter((k) => byKey.has(k)), [queue, byKey]);
  const current = live.length ? byKey.get(live[0])! : null;
  const card = current ? cardOf(current.note) : null;
  const remaining = new Set(live).size;

  const grade = (remembered: boolean) => {
    if (!current || !revealed) return;
    const item = current;
    const k = keyOf(item);
    const prev = known.current.get(k) ?? item.note.review;
    const review = nextReview(prev, remembered, today);
    known.current.set(k, review);
    // 書き込みを待たずに次のカードへ
    setQueue((q) => {
      const rest = (q ?? []).filter((x) => byKey.has(x)).slice(1);
      return remembered ? rest : [...rest, k];
    });
    setRevealed(false);
    setScore((s) => (remembered ? { ...s, ok: s.ok + 1 } : { ...s, again: s.again + 1 }));
    setStatus(null);
    rootRef.current?.focus();
    const gen = scopeGen.current;
    writes.current = writes.current.then(async () => {
      let err: string | null;
      try {
        err = await onGrade(item, review);
      } catch (e) {
        err = e instanceof Error ? e.message : String(e);
      }
      if (!err || scopeGen.current !== gen) return;
      // 記録できなかったカードは前の記録に戻し、今日の列の最後に戻してもう一度出す
      if (prev) known.current.set(k, prev);
      else known.current.delete(k);
      setQueue((q) => (q && !q.includes(k) ? [...q, k] : q));
      setScore((s) => (remembered ? { ...s, ok: s.ok - 1 } : { ...s, again: s.again - 1 }));
      setStatus(`記録できませんでした（このカードはもう一度出します）: ${err}`);
    });
  };

  const reveal = () => {
    if (!current) return;
    setRevealed(true);
    rootRef.current?.focus();
  };

  useModalDialog({ containerRef: rootRef, onClose, initialFocusRef: rootRef });

  // 最新の操作をキーから呼ぶ
  const keys = useRef({ reveal, grade, revealed, hasCard: Boolean(current) });
  keys.current = { reveal, grade, revealed, hasCard: Boolean(current) };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      // 押しっぱなし・修飾キー付き・日本語入力中は答えにしない（同じカードを 2 回答えないように）
      if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((e.key === " " || e.key === "Enter") && !k.revealed && k.hasCard) {
        // ボタン等にフォーカスがあるときはそのボタンの操作を優先する
        if (e.target instanceof HTMLElement && e.target.closest("button, a, input, select, textarea")) return;
        e.preventDefault();
        k.reveal();
      } else if (e.key === "1" && k.revealed) {
        e.preventDefault();
        k.grade(false);
      } else if (e.key === "2" && k.revealed) {
        e.preventDefault();
        k.grade(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const next = nextDue(inScope);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        ref={rootRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="一問一答カード"
        className="flex h-full max-h-[40rem] w-full max-w-3xl flex-col border border-line bg-bg outline-none"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-2 py-1">
          <span className="text-bright">復習</span>
          <span className="text-dim">範囲:</span>
          {currentPath && (
            <button onClick={() => setScope("doc")} className={`btn ${scope === "doc" ? "on" : ""}`} title={currentPath}>
              この資料
            </button>
          )}
          <button onClick={() => setScope("folder")} className={`btn ${scope === "folder" ? "on" : ""}`}>
            フォルダ全体
          </button>
          {queue !== null && total > 0 && (
            <span className="text-dim">
              今日の分 {total} 枚（残り {remaining}）
            </span>
          )}
          <button onClick={onClose} className="btn ml-auto">
            閉じる
          </button>
        </div>

        {error && <p className="border-b border-line px-2 py-1 text-warn">[!] ノートファイルを読み込めません: {error}</p>}

        <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6 py-4">
          {queue === null ? (
            <p className="m-auto text-dim">読み込み中...</p>
          ) : !current || !card ? (
            <div className="m-auto text-center">
              {total === 0 ? (
                <p className="text-bright">今日復習するカードはありません</p>
              ) : (
                <>
                  <p className="text-bright">今日の分は終わりました</p>
                  <p className="mt-1 text-dim">
                    覚えた {score.ok} ／ まだ {score.again}
                  </p>
                </>
              )}
              <p className="mt-2 text-dim">
                {inScope.length === 0
                  ? "種類が「暗記」（記法 /暗）のノートがカードになります"
                  : `暗記のカード ${inScope.length} 枚${next && next > todayStr ? `。次は ${next}` : ""}`}
              </p>
            </div>
          ) : (
            <>
              <p className="truncate text-dim" title={`${current.docPath} ${current.where ?? ""}`}>
                {current.docPath}
                {current.where && `  ${current.where}`}
                {!current.docExists && " (資料なし)"}
              </p>
              <div className="my-auto py-4 text-center">
                <p className="text-lg whitespace-pre-wrap text-bright">
                  {card.frontMath ? <MathText text={card.front} /> : card.front}
                </p>
                <div className="mt-6 border-t border-line pt-6">
                  {revealed ? (
                    <p className="text-lg whitespace-pre-wrap text-accent">
                      {card.backMath ? <MathText text={card.back} /> : card.back}
                    </p>
                  ) : (
                    <button onClick={reveal} className="btn">
                      答えを見る (Space)
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-center gap-4">
                <button onClick={() => grade(false)} disabled={!revealed} className="btn" title="最初の段に戻し、今日のうちにもう一度出します">
                  まだ (1)
                </button>
                <button onClick={() => grade(true)} disabled={!revealed} className="btn" title="次に出す日を延ばします">
                  覚えた (2)
                </button>
                <button
                  onClick={() => onJump(current)}
                  disabled={!current.docExists}
                  className="btn"
                  title={current.docExists ? "資料のこの箇所を開きます" : "資料が見つかりません（ファイル一覧の「孤立したノート」から付け替えられます）"}
                >
                  資料で見る
                </button>
              </div>
            </>
          )}
        </div>

        <div className="border-t border-line px-2 py-1">
          <span className={status ? "text-warn" : "text-dim"}>{status ?? "Space: 答えを見る　1: まだ　2: 覚えた　Esc: 閉じる"}</span>
        </div>
      </div>
    </div>
  );
}
