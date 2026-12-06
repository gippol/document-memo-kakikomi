import { formatDate, isDueDate } from "./noteMeta";
import type { Anchor, Note, NotesFile } from "./notesFile";
import { safeSliceEnd, safeSliceStart } from "./text";

/** 穴埋めの空欄 */
export const BLANK = "（　　　）";

/** 穴埋めの前後に添える資料の文言の長さ（コメントが無いときの手がかり） */
const CONTEXT_MAX = 20;

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** 前後の文言で挟んだ穴埋め（例: `…ベクトルが` + 空欄 + `であるための…`） */
export function cloze(anchor: Anchor): string {
  // Excel のセルなど前後の文言を持たないアンカーは、空欄だけにする
  const before = "prefix" in anchor ? safeSliceEnd(collapse(anchor.prefix), CONTEXT_MAX) : "";
  const after = "suffix" in anchor ? safeSliceStart(collapse(anchor.suffix), CONTEXT_MAX) : "";
  return `${before ? `…${before}` : ""}${BLANK}${after ? `${after}…` : ""}`;
}

/**
 * 一問一答カードの復習の記録（ノートの任意フィールド `review`）。
 * step は覚えた回数の段（-1 はまだ覚えていない）、due は次に出す日、last は最後に復習した日（どれも YYYY-MM-DD）
 */
export interface Review {
  step: number;
  due: string;
  last: string;
}

/** 「覚えた」のたびに 1 段ずつ延ばす間隔（日） */
export const INTERVALS = [1, 3, 7, 14, 30, 60];

/** まだ覚えていない段（新しいカード・「まだ」にしたカード） */
const LEARNING = -1;

export function isReview(v: unknown): v is Review {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.step === "number" &&
    Number.isInteger(r.step) &&
    r.step >= LEARNING &&
    r.step < INTERVALS.length &&
    isDueDate(r.due) &&
    isDueDate(r.last)
  );
}

/** 一問一答カードにするノートか（種類が暗記） */
export const isCard = (n: Note) => n.kind === "memorize";

/** 今日出すカードか（一度も復習していないカードも出す） */
export function isDueCard(n: Note, today: Date): boolean {
  return isCard(n) && (!n.review || n.review.due <= formatDate(today));
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/**
 * 答えた結果から次の記録を作る。
 * 覚えた: 次の段へ進め、その段の日数後に出す（いちばん上の段はそのまま）。
 * まだ: まだ覚えていない段に戻し、今日のうちにもう一度出す
 */
export function nextReview(prev: Review | undefined, remembered: boolean, today: Date): Review {
  const last = formatDate(today);
  if (!remembered) return { step: LEARNING, due: last, last };
  const step = Math.min((prev?.step ?? LEARNING) + 1, INTERVALS.length - 1);
  return { step, due: formatDate(addDays(today, INTERVALS[step])), last };
}

/**
 * カードの表（問題）と裏（答え）。
 * 数式（`$…$`）として描くのはコメントだけ（資料の文言の `$` は数式とは限らず、穴埋めでは前後を切るので `$` が対にならないこともある）
 */
export interface Card {
  front: string;
  back: string;
  frontMath: boolean;
  backMath: boolean;
}

/**
 * ノートからカードを作る。
 * 文言に付けたノートは、問題 = コメント（無ければ前後の文言で挟んだ穴埋め）、答え = 付けた文言。
 * 全体メモは文言が無いので、問題 = 付け先（見出し・スライドなど）、答え = コメント
 */
export function cardOf(n: Note): Card {
  const comment = n.comment.trim();
  const a = n.anchor;
  if (a.type === "place") return { front: placeLabel(n), back: comment || "（コメントなし）", frontMath: false, backMath: !!comment };
  return { front: comment || cloze(a), back: a.quote.trim(), frontMath: !!comment, backMath: false };
}

function placeLabel(n: Note): string {
  const a = n.anchor;
  if (a.type !== "place") return "";
  if (a.scope === "heading" && a.heading) return `§ ${a.heading}`;
  if (a.scope === "slide") return a.heading ? `S${a.slide ?? "?"} ${a.heading}` : `S${a.slide ?? "?"}`;
  if (a.scope === "page") return `p.${a.page ?? "?"}`;
  if (a.scope === "sheet" && a.sheet) return a.sheet;
  return "資料全体";
}

/**
 * ノートファイルのあるノートに復習の記録を付ける。
 * 復習はノートの中身を変えないので、更新日時（updatedAt）は変えない
 */
export function setNoteReview(file: NotesFile, id: string, review: Review): { file: NotesFile; found: boolean } {
  let found = false;
  const notes = file.notes.map((n) => {
    if (n.id !== id || !isCard(n)) return n;
    found = true;
    return { ...n, review };
  });
  return { file: found ? { ...file, notes } : file, found };
}
