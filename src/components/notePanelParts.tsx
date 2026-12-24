import type { AnchorLocation, AnchorStatus } from "../lib/anchor";
import type { NoteKind, Priority } from "../lib/noteMeta";
import type { Note } from "../lib/notesFile";
import { placeLabel, type PlaceOption, type PlaceTarget } from "../lib/place";
import type { CellRange } from "../lib/sheet";

/** ノートが現在の資料で指している範囲（全体メモはスライド・見出しの先頭、またはシート） */
export type NoteTarget = { kind: "text"; start: number; end: number } | { kind: "cell"; sheet: string; range: CellRange } | PlaceTarget;

export interface NoteView extends AnchorLocation {
  note: Note;
  status: AnchorStatus;
  /** 現在の資料の版と異なる版で作成されたノート */
  stale: boolean;
  /** 見つからない（orphaned）ときは null */
  target: NoteTarget | null;
  /** Excel: シート名とセル範囲（例: "予算!B3:D5"） */
  cell?: string;
  /** 「位置」順に並べるときのキー */
  sortKey: number;
  /** 全体メモの付け先（今の資料でのスライド番号・タイトル） */
  place?: PlaceOption;
}

export type SortMode = "position" | "timeline" | "priority";

/** 一覧の絞り込み。open: 未完了の宿題・未回答の質問 */
export type NoteFilter = "all" | "open" | NoteKind;

/** 種類ごとの文字色（紙側のハイライト色と対応） */
export const KIND_STYLE: Record<NoteKind, string> = {
  memo: "text-kind-memo",
  decision: "text-kind-decision",
  action: "text-kind-action",
  question: "text-kind-question",
  risk: "text-kind-risk",
  memorize: "text-kind-memorize",
};

/** 種類ごとの色チップ（フィルタ・種類ボタン用） */
const KIND_BG: Record<NoteKind, string> = {
  memo: "bg-kind-memo",
  decision: "bg-kind-decision",
  action: "bg-kind-action",
  question: "bg-kind-question",
  risk: "bg-kind-risk",
  memorize: "bg-kind-memorize",
};

/** カード左辺の種類カラー（非アクティブ時。アクティブ時は橙を優先する） */
export const KIND_CARD_BORDER: Record<NoteKind, string> = {
  memo: "border-l-kind-memo/45",
  decision: "border-l-kind-decision/75",
  action: "border-l-kind-action/75",
  question: "border-l-kind-question/75",
  risk: "border-l-kind-risk/75",
  memorize: "border-l-kind-memorize/75",
};

/** 引用ブロック左辺の種類カラー */
const KIND_QUOTE_BORDER: Record<NoteKind, string> = {
  memo: "border-kind-memo/70",
  decision: "border-kind-decision/70",
  action: "border-kind-action/70",
  question: "border-kind-question/70",
  risk: "border-kind-risk/70",
  memorize: "border-kind-memorize/70",
};

/** 優先度の文字色（高は目立たせ、低は控えめに） */
export const PRIORITY_STYLE: Record<Priority, string> = {
  high: "text-warn",
  medium: "text-fg",
  low: "text-dim",
};

export const NOTE_INPUT_CLASS = "border border-dim bg-bg px-1 text-bright caret-bright outline-none placeholder:text-dim focus:border-fg";

/** 種類の色を示す小さな四角（反転した .btn.on の上でも見えるよう薄い縁を付ける） */
export function KindDot({ kind }: { kind: NoteKind }) {
  return <span aria-hidden="true" className={`mr-[0.4ch] inline-block h-[0.65em] w-[0.65em] align-middle border border-bg/40 ${KIND_BG[kind]}`} />;
}

export function fmtNoteDate(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 全体メモの付け先 */
export function PlaceLine({ place }: { place: PlaceOption }) {
  return <div className="mt-1 text-dim">◇ {placeLabel(place)}</div>;
}

/** 引用した文言。赤シートで隠しているときは赤い帯（クリックで見る）。見せているものはクリックで隠し直せる */
export function Quote({
  text,
  kind,
  hidden = false,
  sheetCovered = false,
  onToggleSheet,
}: {
  text: string;
  kind?: NoteKind;
  hidden?: boolean;
  sheetCovered?: boolean;
  onToggleSheet?(): void;
}) {
  if (hidden) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSheet?.();
        }}
        className="mt-1 block w-full border-l-2 border-sheet pl-[1ch] text-left"
        title="赤シートで隠しています。クリックで見る"
      >
        <span className="inline-block h-[1.2em] w-full max-w-[24ch] bg-sheet align-middle" />
      </button>
    );
  }
  const border = kind ? KIND_QUOTE_BORDER[kind] : "border-[#b9d7f2]/70";
  return (
    <div
      className={`mt-1 line-clamp-3 whitespace-pre-line border-l-2 ${border} pl-[1ch] text-dim ${sheetCovered ? "cursor-pointer" : ""}`}
      title={sheetCovered ? "クリックで赤シートで隠し直す" : undefined}
      onClick={
        sheetCovered
          ? (e) => {
              e.stopPropagation();
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
              onToggleSheet?.();
            }
          : undefined
      }
    >
      {text}
    </div>
  );
}
