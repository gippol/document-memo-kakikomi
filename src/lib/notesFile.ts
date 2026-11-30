import type { TextAnchor } from "./anchor";
import { nextDoneBy } from "./author";
import { fieldsPatch, isDueDate, isNoteKind, isPriority, nextDoneAt, type NoteFields, type NoteKind, type Priority } from "./noteMeta";
import { PLACE_SCOPES, type PlaceAnchor } from "./place";
import { isReview, type Review } from "./review";
import { parseRef, type CellAnchor } from "./sheet";

/** Markdown・Word・PowerPoint はテキスト範囲、Excel はセル範囲にノートを付ける。全体メモは資料全体・スライド・シート・見出しの節 */
export type Anchor = TextAnchor | CellAnchor | PlaceAnchor;

export const NOTES_FILE_VERSION = 1;
export const NOTES_SUFFIX = ".notes.json";

export interface Note {
  id: string;
  /** 種類。無いときはメモ（v1 の任意フィールド。古い版のアプリでも読める） */
  kind?: NoteKind;
  comment: string;
  /** 担当者（宿題・質問・リスクのみ） */
  assignee?: string;
  /** 期限 YYYY-MM-DD（宿題・質問・リスクのみ） */
  due?: string;
  /** 優先度（宿題・質問のみ） */
  priority?: Priority;
  /** 影響（リスクのみ。値は優先度と同じ high / medium / low で、表示は大・中・小） */
  impact?: Priority;
  /** 宿題は完了、質問は回答済み、リスクは解消 */
  done?: boolean;
  /** 完了（回答済み）にした日時 ISO 8601（done のときだけ。この記録を始める前に完了にしたノートには無い） */
  doneAt?: string;
  /** 完了（回答済み）にした人（done のときだけ。名前を決めていなければ無い） */
  doneBy?: string;
  /** 決定のみ: この決定で置き換えた前の決定 */
  supersedes?: Supersedes;
  /** 暗記のみ: 一問一答カードの復習の記録 */
  review?: Review;
  /** 書いた人（名前を決めていなければ無い） */
  author?: string;
  createdAt: string;
  updatedAt: string;
  anchor: Anchor;
}

/**
 * 決定を変えたときの、前の決定への参照（経緯を追うため）。
 * 前の決定は ID で探し、同じ ID が複数あれば doc で見分ける。
 */
export interface Supersedes {
  /** 前の決定のノート ID */
  id: string;
  /** 前の決定を付けた資料の、この資料のフォルダからの相対パス（同じ資料ならファイル名） */
  doc: string;
  /** 置き換えたときの前の決定の内容（資料を読まずに表示するための控え） */
  text: string;
}

export interface NotesFile {
  version: number;
  source: { file: string };
  notes: Note[];
  /**
   * 形式が不正で読めなかったノート（手での編集・Git の merge 失敗など）。
   * 表示はしないが、データを失わないよう保存時はそのまま書き戻す
   */
  invalid: unknown[];
}

export function emptyNotesFile(docPath: string): NotesFile {
  return { version: NOTES_FILE_VERSION, source: { file: baseName(docPath) }, notes: [], invalid: [] };
}

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

export function parseNotesFile(json: string, docPath: string): NotesFile {
  const data = JSON.parse(json);
  if (typeof data !== "object" || data === null || !Array.isArray(data.notes)) {
    throw new Error("ノートファイルの形式が不正です");
  }
  if (typeof data.version === "number" && data.version > NOTES_FILE_VERSION) {
    throw new Error(`未対応のノートファイルのバージョンです (v${data.version})`);
  }
  const notes: Note[] = [];
  const invalid: unknown[] = [];
  for (const n of data.notes as unknown[]) {
    if (isNote(n)) notes.push(n);
    else invalid.push(n);
  }
  return {
    version: NOTES_FILE_VERSION,
    source: { file: typeof data.source?.file === "string" ? data.source.file : baseName(docPath) },
    notes: dedupeIds(notes, invalid),
    invalid,
  };
}

// ---------- 形式の検証 ----------

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOffset = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const optStr = (v: unknown) => v === undefined || isStr(v);
const optNum = (v: unknown) => v === undefined || (typeof v === "number" && Number.isFinite(v));

function isTextAnchor(a: Obj): boolean {
  return (
    isStr(a.quote) &&
    isStr(a.prefix) &&
    isStr(a.suffix) &&
    isOffset(a.start) &&
    isOffset(a.end) &&
    a.start <= a.end &&
    isStr(a.sourceSha256) &&
    optNum(a.lineStart) &&
    optNum(a.lineEnd) &&
    optNum(a.paragraph) &&
    optStr(a.heading) &&
    optNum(a.slide) &&
    optNum(a.slideId) &&
    optNum(a.page)
  );
}

function isCellAnchor(a: Obj): boolean {
  return (
    isStr(a.sheet) &&
    isStr(a.ref) &&
    parseRef(a.ref) !== null &&
    isStr(a.quote) &&
    Array.isArray(a.values) &&
    a.values.every((row) => Array.isArray(row) && row.every(isStr)) &&
    optStr(a.rowHeader) &&
    optStr(a.colHeader) &&
    isStr(a.sourceSha256)
  );
}

function isPlaceAnchor(a: Obj): boolean {
  if (!(PLACE_SCOPES as unknown[]).includes(a.scope) || !isStr(a.quote) || !isStr(a.sourceSha256)) return false;
  if (!optNum(a.slide) || !optNum(a.slideId) || !optNum(a.page) || !optStr(a.sheet) || !optStr(a.heading)) return false;
  if (a.scope === "slide") return typeof a.slideId === "number";
  if (a.scope === "page") return typeof a.page === "number";
  if (a.scope === "sheet") return isStr(a.sheet);
  if (a.scope === "heading") return isStr(a.heading);
  return true;
}

function isSupersedes(s: unknown): boolean {
  return isObj(s) && isStr(s.id) && !!s.id && isStr(s.doc) && !!s.doc && isStr(s.text);
}

/**
 * ノートの種類・コメント・担当者・期限・優先度・完了状態を変える。
 * 完了にした日時と人（by）を記録し（未完了に戻すと消す）、置き換えのリンクは決定のときだけ残す
 */
export function withFields(n: Note, fields: NoteFields, now: string, by?: string): Note {
  const patch = fieldsPatch(fields);
  return {
    ...n,
    ...patch,
    doneAt: nextDoneAt(n, patch.done, now),
    doneBy: nextDoneBy(n, patch.done, by),
    supersedes: patch.kind === "decision" ? n.supersedes : undefined,
    updatedAt: now,
  };
}

/** 表示・保存に必要な項目がそろったノートか */
export function isNote(v: unknown): v is Note {
  if (!isObj(v)) return false;
  if (!isStr(v.id) || !v.id || !isStr(v.comment) || !isStr(v.createdAt) || !isStr(v.updatedAt)) return false;
  if (v.kind !== undefined && !isNoteKind(v.kind)) return false;
  if (!optStr(v.assignee) || (v.due !== undefined && !isDueDate(v.due))) return false;
  if (v.priority !== undefined && !isPriority(v.priority)) return false;
  if (v.impact !== undefined && !isPriority(v.impact)) return false;
  if (v.done !== undefined && typeof v.done !== "boolean") return false;
  if (!optStr(v.doneAt) || !optStr(v.doneBy) || !optStr(v.author)) return false;
  if (v.supersedes !== undefined && !isSupersedes(v.supersedes)) return false;
  if (v.review !== undefined && !isReview(v.review)) return false;
  const a = v.anchor;
  if (!isObj(a)) return false;
  if (a.type === "text") return isTextAnchor(a);
  if (a.type === "cell") return isCellAnchor(a);
  if (a.type === "place") return isPlaceAnchor(a);
  return false;
}

/** Git で差分が読みやすいよう、キー順を固定し整形して出力する */
export function serializeNotesFile(file: NotesFile): string {
  const ordered = {
    version: file.version,
    source: { file: file.source.file },
    notes: [
      ...file.notes.map((n) => ({
        id: n.id,
        // メモ・空の項目は書かない（JSON.stringify は undefined のキーを出力しない）
        kind: n.kind && n.kind !== "memo" ? n.kind : undefined,
        comment: n.comment,
        assignee: n.assignee || undefined,
        due: n.due || undefined,
        priority: n.priority || undefined,
        impact: n.impact || undefined,
        done: n.done || undefined,
        doneAt: (n.done && n.doneAt) || undefined,
        doneBy: (n.done && n.doneBy) || undefined,
        supersedes: n.supersedes ? { id: n.supersedes.id, doc: n.supersedes.doc, text: n.supersedes.text } : undefined,
        review: n.review && n.kind === "memorize" ? { step: n.review.step, due: n.review.due, last: n.review.last } : undefined,
        author: n.author || undefined,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        anchor: orderAnchor(n.anchor),
      })),
      // 読めなかったノートは消さずに末尾へそのまま残す
      ...file.invalid,
    ],
  };
  return JSON.stringify(ordered, null, 2) + "\n";
}

function orderAnchor(a: Anchor) {
  if (a.type === "place") {
    return {
      type: a.type,
      scope: a.scope,
      slide: a.slide,
      slideId: a.slideId,
      page: a.page,
      sheet: a.sheet,
      heading: a.heading,
      quote: a.quote,
      sourceSha256: a.sourceSha256,
    };
  }
  if (a.type === "cell") {
    return {
      type: a.type,
      sheet: a.sheet,
      ref: a.ref,
      quote: a.quote,
      values: a.values,
      rowHeader: a.rowHeader,
      colHeader: a.colHeader,
      sourceSha256: a.sourceSha256,
    };
  }
  return {
    type: a.type,
    quote: a.quote,
    prefix: a.prefix,
    suffix: a.suffix,
    start: a.start,
    end: a.end,
    lineStart: a.lineStart,
    lineEnd: a.lineEnd,
    paragraph: a.paragraph,
    heading: a.heading,
    slide: a.slide,
    slideId: a.slideId,
    page: a.page,
    sourceSha256: a.sourceSha256,
  };
}

/**
 * 孤立したノートファイル（source）を、付け替え先の資料のノートファイル（target。無ければ null）に統合する。
 * ID が重なるノートには新しい ID を振る。読めなかったノートもそのまま引き継ぐ。
 */
export function mergeNotesFiles(target: NotesFile | null, source: NotesFile, targetDocPath: string): NotesFile {
  const base = target ?? emptyNotesFile(targetDocPath);
  const invalid = [...base.invalid, ...source.invalid];
  const notes = [...base.notes];
  for (const n of source.notes) {
    const taken = notes.some((m) => m.id === n.id) || invalid.some((m) => isObj(m) && m.id === n.id);
    notes.push(taken ? { ...n, id: nextNoteId(notes, invalid, Date.parse(n.createdAt) || Date.now()) } : n);
  }
  return { version: NOTES_FILE_VERSION, source: { file: baseName(targetDocPath) }, notes, invalid };
}

// ---------- ノート ID ----------

/** Crockford Base32（ULID と同じ文字。I・L・O・U を含まない）を小文字で */
const B32 = "0123456789abcdefghjkmnpqrstvwxyz";
const TIME_LEN = 10;
const RANDOM_LEN = 8;

function randomBase32(len: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => B32[b & 31]).join("");
}

function timeBase32(ms: number): string {
  let t = Math.max(0, Math.floor(ms));
  let s = "";
  for (let i = 0; i < TIME_LEN; i++) {
    s = B32[t % 32] + s;
    t = Math.floor(t / 32);
  }
  return s;
}

/**
 * 新しいノート ID（ULID 風: `note-` + 作成時刻 10 文字 + ランダム 8 文字）。
 * 連番と違い、Git の別ブランチで同時にノートを追加しても衝突しない。文字列順で作成順に並ぶ。
 * 旧形式の `note-001` もそのまま有効。
 */
export function nextNoteId(
  notes: Note[],
  invalid: unknown[] = [],
  now: number = Date.now(),
  random: (len: number) => string = randomBase32,
): string {
  // 読めなかったノートの ID とも重ならないようにする
  const used = new Set([...notes.map((n) => n.id), ...invalid.map((n) => (isObj(n) && isStr(n.id) ? n.id : ""))]);
  for (;;) {
    const id = `note-${timeBase32(now)}${random(RANDOM_LEN)}`;
    if (!used.has(id)) return id;
  }
}

/**
 * Git の merge などで同じ ID のノートが複数あると、表示・選択が混ざる。
 * 2 件目以降に新しい ID を振り直す（ファイルには次に保存したときに反映される）。
 */
function dedupeIds(notes: Note[], invalid: unknown[]): Note[] {
  const seen = new Set<string>();
  const out: Note[] = [];
  for (const n of notes) {
    if (seen.has(n.id)) {
      const id = nextNoteId(out, invalid, Date.parse(n.createdAt) || Date.now());
      out.push({ ...n, id });
      seen.add(id);
    } else {
      out.push(n);
      seen.add(n.id);
    }
  }
  return out;
}
