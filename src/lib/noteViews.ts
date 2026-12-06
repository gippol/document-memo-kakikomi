import { resolveAnchor, type AnchorLocation } from "./anchor";
import type { LoadedDoc } from "./document";
import type { PageSpan, SlideSpan } from "./dom";
import { isOpen, levelOf, priorityRank, type NoteKind } from "./noteMeta";
import type { Note, NotesFile } from "./notesFile";
import { resolvePlace, type HeadingSpan } from "./place";
import { formatRef, headerLabel, headersAt, resolveCellAnchor } from "./sheet";
import type { NoteFilter, NoteTarget, NoteView, SortMode } from "../components/NotesPanel";
import type { HighlightSpec } from "../components/Viewer";
import type { CellHighlight } from "../components/SheetViewer";

/** 表示テキスト上の範囲から、資料上の位置（行・段落・スライドなど）を求める */
export type Locate = (start: number, end: number) => AnchorLocation;

/**
 * 現在の資料に対して各ノートの位置を解決し、一覧・ハイライト用の情報を作る。
 * docText は表示テキスト（Markdown・Word・PowerPoint）。描画前は null。
 */
export function buildNoteViews(
  notesFile: NotesFile | null,
  doc: LoadedDoc | null,
  docText: string | null,
  slides: SlideSpan[],
  pages: PageSpan[],
  headings: HeadingSpan[],
  locate: Locate,
): NoteView[] {
  if (!notesFile || !doc) return [];
  const sheets = doc.kind === "xlsx" ? doc.book.sheets.map((s) => s.name) : [];
  return notesFile.notes.map((note): NoteView => {
    if (note.anchor.type === "place") {
      // 全体メモは文言に付けていないので、資料が更新されても古くならない
      const r = resolvePlace(note.anchor, { slides, pages, headings, sheets });
      const base = { note, stale: false, target: r.target, sortKey: r.sortKey, place: r.place };
      if (!r.found) return { ...base, status: "orphaned" };
      return { ...base, status: "ok", slide: r.place.slide, slideId: r.place.slideId, page: r.place.page, heading: r.place.heading };
    }
    const stale = note.anchor.sourceSha256 !== doc.sha256;
    const lost: NoteView = { note, status: "orphaned", stale, target: null, sortKey: Infinity };
    if (note.anchor.type === "cell") {
      if (doc.kind !== "xlsx") return lost;
      const r = resolveCellAnchor(doc.book, note.anchor);
      if (r.status === "orphaned") return lost;
      const idx = doc.book.sheets.findIndex((s) => s.name === r.sheet);
      const sheet = doc.book.sheets[idx];
      return {
        note,
        status: r.status,
        stale,
        target: { kind: "cell", sheet: r.sheet, range: r.range },
        cell: `${r.sheet}!${formatRef(r.range)}`,
        heading: headerLabel(r.status === "ok" ? note.anchor : headersAt(sheet, r.range.r1, r.range.c1)),
        sortKey: idx * 1e8 + r.range.r1 * 1e3 + r.range.c1,
      };
    }
    if (doc.kind === "xlsx" || docText === null) return lost;
    // PowerPoint: 同じ ID のスライド（並べ替えても変わらない）の中を優先して探す
    const sid = note.anchor.slideId;
    const scope = sid !== undefined ? slides.find((s) => s.id === sid) : undefined;
    const r = resolveAnchor(docText, note.anchor, scope);
    if (r.status === "orphaned") return lost;
    // 位置が変わっていなければ記録した位置情報をそのまま使い、変わっていれば今の資料で求め直す
    const loc: AnchorLocation =
      r.status === "ok" && !stale
        ? {
            lineStart: note.anchor.lineStart,
            lineEnd: note.anchor.lineEnd,
            paragraph: note.anchor.paragraph,
            // 見出しを記録していなかった頃の Markdown・PDF のノートは、今の資料から求める
            heading: note.anchor.heading ?? (doc.kind === "markdown" || doc.kind === "pdf" ? locate(r.start, r.end).heading : undefined),
            slide: note.anchor.slide,
            slideId: note.anchor.slideId,
            page: note.anchor.page,
          }
        : locate(r.start, r.end);
    const target: NoteTarget = { kind: "text", start: r.start, end: r.end };
    return { note, status: r.status, stale, target, sortKey: r.start, ...loc };
  });
}

/**
 * 一覧の並び順。
 * - position: 資料上の位置順（見つからないものは末尾）
 * - timeline: 新しい順
 * - priority: 未完了の宿題・質問・リスクを優先度（リスクは影響。高 → 中・なし → 低）・期限の近い順に先頭へ。残りは位置順
 */
export function sortNoteViews(views: NoteView[], mode: SortMode): NoteView[] {
  const arr = [...views];
  const lost = (v: NoteView) => (v.status === "orphaned" ? 1 : 0);
  const byPosition = (a: NoteView, b: NoteView) => lost(a) - lost(b) || a.sortKey - b.sortKey;
  if (mode === "position") {
    arr.sort(byPosition);
  } else if (mode === "priority") {
    const open = (v: NoteView) => (isOpen({ kind: kindOf(v.note), done: v.note.done }) ? 0 : 1);
    const rank = (v: NoteView) => (open(v) === 0 ? priorityRank(levelOf(v.note)) : 0);
    arr.sort(
      (a, b) =>
        open(a) - open(b) ||
        rank(a) - rank(b) ||
        (open(a) === 0 ? (a.note.due ?? "9999").localeCompare(b.note.due ?? "9999") : 0) ||
        byPosition(a, b),
    );
  } else {
    arr.sort((a, b) => b.note.createdAt.localeCompare(a.note.createdAt));
  }
  return arr;
}

/** Markdown は行番号、Word は段落番号、PowerPoint はスライド番号、PDF はページ番号、Excel はセル範囲で位置を表す（見つからなければ null） */
export function locationLabel(v: NoteView): string | null {
  if (v.status === "orphaned") return null;
  if (v.place) {
    if (v.place.scope === "doc") return "全体";
    if (v.place.scope === "sheet") return v.place.sheet ?? null;
    if (v.place.scope === "heading") return "§";
  }
  if (v.cell) return v.cell;
  if (v.slide !== undefined) return `S${v.slide}`;
  if (v.page !== undefined) return `p.${v.page}`;
  if (v.lineStart !== undefined) {
    return v.lineEnd && v.lineEnd !== v.lineStart ? `L${v.lineStart}-${v.lineEnd}` : `L${v.lineStart}`;
  }
  if (v.paragraph !== undefined) return `¶${v.paragraph}`;
  return null;
}

/** 種類が無いノートはメモ */
export const kindOf = (n: Note): NoteKind => n.kind ?? "memo";

/** 絞り込みに当てはまるノートか。open: 未完了の宿題・未回答の質問 */
export function matchesFilter(note: Pick<Note, "kind" | "done">, filter: NoteFilter): boolean {
  const kind = note.kind ?? "memo";
  if (filter === "all") return true;
  if (filter === "open") return isOpen({ kind, done: note.done });
  return kind === filter;
}

export function filterNoteViews(views: NoteView[], filter: NoteFilter): NoteView[] {
  return filter === "all" ? views : views.filter((v) => matchesFilter(v.note, filter));
}

/** 検索用に文字をそろえる（全角英数・半角カナの違い、大文字小文字を無視する） */
function fold(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

export type SearchableNote = Partial<Pick<Note, "id" | "comment" | "assignee" | "author" | "anchor">>;

/**
 * ノート一覧の検索語に当てはまるか（空白区切りですべての語を含むもの。空なら全部）。
 * コメント・引用・担当者（@付きでも可）・書いた人・ID・見出し・セル位置を対象にする
 */
export function matchesNoteQuery(note: SearchableNote, query: string, extra?: { heading?: string; cell?: string }): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(
    [
      note.comment ?? "",
      note.anchor?.quote ?? "",
      note.assignee ? `@${note.assignee}` : "",
      note.author ?? "",
      note.id ?? "",
      extra?.heading ?? "",
      extra?.cell ?? "",
    ].join("\n"),
  );
  return words.every((w) => hay.includes(w));
}

export function searchNoteViews(views: NoteView[], query: string): NoteView[] {
  if (!query.trim()) return views;
  return views.filter((v) => matchesNoteQuery(v.note, query, v));
}

/** 絞り込みボタンに出す件数 */
export function countByFilter(views: NoteView[]): Record<NoteFilter, number> {
  const c: Record<NoteFilter, number> = { all: views.length, open: 0, memo: 0, decision: 0, action: 0, question: 0, risk: 0, memorize: 0 };
  for (const v of views) {
    const kind = kindOf(v.note);
    c[kind]++;
    if (isOpen({ ...v.note, kind })) c.open++;
  }
  return c;
}

/** hidden: 赤シートで隠すノート */
export function textHighlights(views: NoteView[], hidden: (n: Note) => boolean = () => false): HighlightSpec[] {
  return views.flatMap((v) =>
    v.target?.kind === "text"
      ? [{ id: v.note.id, start: v.target.start, end: v.target.end, stale: v.status === "fuzzy", kind: kindOf(v.note), hidden: hidden(v.note) }]
      : [],
  );
}

export function cellHighlights(views: NoteView[], hidden: (n: Note) => boolean = () => false): CellHighlight[] {
  return views.flatMap((v) =>
    v.target?.kind === "cell"
      ? [{ id: v.note.id, sheet: v.target.sheet, range: v.target.range, stale: v.status === "fuzzy", kind: kindOf(v.note), hidden: hidden(v.note) }]
      : [],
  );
}

export interface StaleSummary {
  /** 資料の更新の影響を受けたノートの数 */
  total: number;
  moved: number;
  fuzzy: number;
  orphaned: number;
}

export function summarizeStale(views: NoteView[]): StaleSummary {
  const s: StaleSummary = { total: 0, moved: 0, fuzzy: 0, orphaned: 0 };
  for (const v of views) {
    if (!v.stale && v.status === "ok") continue;
    s.total++;
    if (v.status === "moved") s.moved++;
    if (v.status === "fuzzy") s.fuzzy++;
    if (v.status === "orphaned") s.orphaned++;
  }
  return s;
}
