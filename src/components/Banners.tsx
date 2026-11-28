import type { StaleSummary } from "../lib/noteViews";
import { NOTES_SUFFIX } from "../lib/notesFile";

/**
 * ヘッダーの下に出すお知らせの帯。上から順に
 * エラー・お知らせ・期限前の通知・保存の競合・読めないノート・資料の更新で古くなったノート
 */
export function Banners(props: {
  errors: (string | null)[];
  notice: string | null;
  onDismissNotice(): void;
  dueNotice: string | null;
  onShowBoard(): void;
  onDismissDue(): void;
  conflictNotice: string | null;
  onDismissConflict(): void;
  /** 形式が不正で表示していないノート（ノートファイルの資料のパスと件数） */
  invalid: { path: string; count: number } | null;
  stale: StaleSummary;
  /** 古くなったノートを現在の版で確定する（押せないときは undefined） */
  onConfirmStale?: () => void;
}) {
  const { stale } = props;
  return (
    <>
      {props.errors
        .filter((m): m is string => !!m)
        .map((m) => (
          <div key={m} className="border-b border-line px-3 py-1 text-bright">
            [!] {m}
          </div>
        ))}
      {props.notice && (
        <div className="flex items-start gap-2 border-b border-line px-3 py-1">
          <span className="min-w-0 flex-1">[i] {props.notice}</span>
          <button onClick={props.onDismissNotice} className="btn shrink-0">
            閉じる
          </button>
        </div>
      )}
      {props.dueNotice && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-1">
          <span className="min-w-0 flex-1">
            <span className="text-accent">[!]</span> {props.dueNotice}
          </span>
          <button onClick={props.onShowBoard} className="btn shrink-0">
            BOARD で見る
          </button>
          <button onClick={props.onDismissDue} className="btn shrink-0">
            閉じる
          </button>
        </div>
      )}
      {props.conflictNotice && (
        <div className="flex items-start gap-2 border-b border-line px-3 py-1 text-bright">
          <span className="min-w-0 flex-1">[!] {props.conflictNotice}</span>
          <button onClick={props.onDismissConflict} className="btn shrink-0">
            閉じる
          </button>
        </div>
      )}
      {props.invalid && props.invalid.count > 0 && (
        <div className="border-b border-line px-3 py-1">
          <span className="text-bright">[W]</span> {props.invalid.path}
          {NOTES_SUFFIX} に形式が不正なノートが {props.invalid.count}件あり、表示していません（ファイルにはそのまま残します）
        </div>
      )}
      {stale.total > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1">
          <span>
            <span className="text-bright">[W]</span> 資料がノート作成後に更新されています: {stale.total}件
            {stale.moved > 0 && ` / 自動追従 ${stale.moved}`}
            {stale.fuzzy > 0 && ` / 引用文変更 ${stale.fuzzy}`}
            {stale.orphaned > 0 && ` / 該当なし ${stale.orphaned}`}
          </span>
          {stale.total > stale.orphaned && (
            <button onClick={props.onConfirmStale} disabled={!props.onConfirmStale} className="btn">
              現在の版で確定
            </button>
          )}
        </div>
      )}
    </>
  );
}
