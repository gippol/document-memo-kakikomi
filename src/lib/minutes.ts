import type { NoteView } from "../components/NotesPanel";
import { daysLate, DONE_LABEL, doneAtLabel, dueLabel, formatDate, hasTask, KINDS, levelText, NOTE_KINDS, type NoteKind, type Priority } from "./noteMeta";
import { kindOf, locationLabel, sortNoteViews } from "./noteViews";
import { safeTruncate } from "./text";

export interface MinutesOptions {
  /** 資料のパス（フォルダからの相対パス） */
  docPath: string;
  /** 書き出した日（期限の表示に使う） */
  today: Date;
  /** 会議の日 YYYY-MM-DD（ある回だけを書き出すとき）。無ければ書き出した日 */
  meetingDate?: string;
  /** 引用（ノートを付けた資料の文言）を含める */
  includeQuotes: boolean;
}

const QUOTE_MAX = 120;
const NO_HEADING = "（見出しなし）";
const WHOLE_DOC = "（資料全体）";
const LOST = "（資料に見つからないノート）";

/** 引用を 1 行・最大 QUOTE_MAX 文字にする */
export function oneLine(text: string, max = QUOTE_MAX): string {
  const s = text.replace(/\s+/g, " ").trim();
  return safeTruncate(s, max);
}

/** 複数行のコメントを箇条書きの続きとして字下げする */
export function indentRest(text: string, indent: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line, i) => (i === 0 ? line : line ? indent + line : ""))
    .join("\n");
}

/** コメントが空ならノートを付けた文言を本文にする（全体メモは文言が無い） */
export function body(v: NoteView): string {
  if (v.note.comment.trim()) return v.note.comment;
  return v.place ? "（コメントなし）" : `「${oneLine(v.note.anchor.quote)}」`;
}

/** 議題ごとにまとめるときの見出し（Excel はシート、PowerPoint はスライド、PDF はページ） */
export function groupOf(v: NoteView): string {
  if (v.status === "orphaned") return LOST;
  if (v.place?.scope === "doc") return WHOLE_DOC;
  if (v.place?.scope === "sheet") return v.place.sheet ?? NO_HEADING;
  if (v.cell) return v.cell.slice(0, v.cell.lastIndexOf("!"));
  if (v.slide !== undefined) return `S${v.slide} ${v.heading ?? ""}`.trim();
  if (v.page !== undefined) return `p.${v.page}`;
  return v.heading || NO_HEADING;
}

/** 決定・宿題・質問の行末に付ける出典（見出しと位置） */
function sourceOf(v: NoteView): string {
  if (v.status === "orphaned") return "位置不明";
  if (v.place?.scope === "doc") return "資料全体";
  if (v.place?.scope === "heading") return `§ ${v.place.heading}`;
  const loc = locationLabel(v);
  // Excel の見出しは行・列の見出しなので、セル範囲と並べる
  const heading = v.slide !== undefined ? undefined : v.heading;
  return [heading && `§ ${heading}`, loc].filter(Boolean).join(" ");
}

/**
 * 宿題・質問・リスクの担当者・期限・優先度（リスクは影響）・完了日の表記
 * （例: `@田中 〜12/1 優先度:高`、`@佐藤 影響:大`、`@田中 〜12/1 完了:12/3(佐藤) 2日遅れ`。完了にした人は担当者と紛れないよう括弧に入れる。リスクは `解消:12/3`）
 */
export function taskMeta(
  n: { kind?: NoteKind; assignee?: string; due?: string; priority?: Priority; impact?: Priority; done?: boolean; doneAt?: string; doneBy?: string },
  today: Date,
): string {
  const doneDate = n.done ? doneAtLabel(n.doneAt, today) : null;
  const doneOn = doneDate && n.doneBy ? `${doneDate}(${n.doneBy})` : doneDate;
  const late = n.done ? daysLate(n.due, n.doneAt) : 0;
  const level = levelText(n);
  return [
    n.assignee && `@${n.assignee}`,
    n.due && `〜${dueLabel(n.due, today)}`,
    level && `${level.name}:${level.value}`,
    doneOn && `${n.kind && hasTask(n.kind) ? DONE_LABEL[n.kind] : "完了"}:${doneOn}`,
    late > 0 && `${late}日遅れ`,
  ]
    .filter(Boolean)
    .join(" ");
}

function taskLine(v: NoteView, kind: NoteKind, today: Date): string {
  const n = v.note;
  const meta = taskMeta(n, today);
  const head = hasTask(kind) ? `- [${n.done ? "x" : " "}] ` : "- ";
  // 箇条書きの続きは 2 文字下げる（4 文字以上下げると Markdown ではコードブロックになる）
  const text = indentRest(body(v), "  ");
  return `${head}${text}${meta ? ` — ${meta}` : ""}（${sourceOf(v)}）`;
}

function quoteLine(v: NoteView, indent: string, opts: MinutesOptions): string[] {
  if (!opts.includeQuotes || !v.note.comment.trim() || v.place) return [];
  return [`${indent}> ${oneLine(v.note.anchor.quote)}`];
}

/** 先頭に集める節（決定事項・宿題・質問・リスク）。節の無い種類（メモ）は資料の見出しごとにまとめる */
const SECTIONS = NOTE_KINDS.flatMap((kind) => {
  const title = KINDS[kind].minutesTitle;
  return title ? [{ kind, title }] : [];
});

/**
 * 資料に付けたノートから議事録の Markdown を作る。
 * 決定事項・宿題・質問・リスクを先頭に集め、残りのメモは資料の見出し（スライド・シート）ごとにまとめる。
 * どの節も資料上の位置順に並べる。
 */
export function buildMinutes(views: NoteView[], opts: MinutesOptions): string {
  const sorted = sortNoteViews(views, "position");
  const name = opts.docPath.split("/").pop() ?? opts.docPath;
  const out: string[] = [`# 議事録: ${name}`, "", `- 日付: ${opts.meetingDate ?? formatDate(opts.today)}`, `- 資料: ${opts.docPath}`];

  if (sorted.length === 0) {
    out.push("", "（ノートなし）");
    return out.join("\n") + "\n";
  }

  for (const { kind, title } of SECTIONS) {
    const items = sorted.filter((v) => kindOf(v.note) === kind);
    if (items.length === 0) continue;
    out.push("", `## ${title}`, "");
    for (const v of items) {
      out.push(taskLine(v, kind, opts.today));
      out.push(...quoteLine(v, "  ", opts));
      // 決定を変えたときは、置き換えた前の決定を添える（控えの内容）
      if (kind === "decision" && v.note.supersedes) out.push(`  - 置き換え元: ${oneLine(v.note.supersedes.text) || "（内容不明）"}`);
    }
  }

  const memos = sorted.filter((v) => !KINDS[kindOf(v.note)].minutesTitle);
  if (memos.length > 0) {
    out.push("", "## メモ");
    // 位置順のまま、見出しが同じものをまとめる（同じ見出しが離れて出てきたら、最初に出た所へ寄せる）
    const groups = new Map<string, NoteView[]>();
    for (const v of memos) {
      const g = groupOf(v);
      groups.set(g, [...(groups.get(g) ?? []), v]);
    }
    for (const [g, items] of groups) {
      out.push("", `### ${g}`, "");
      for (const v of items) {
        // 全体メモは見出しそのものに付いているので、位置を繰り返さない
        const loc = v.place ? null : locationLabel(v);
        out.push(`- ${indentRest(body(v), "  ")}${loc ? `（${loc}）` : ""}`);
        out.push(...quoteLine(v, "  ", opts));
      }
    }
  }
  return out.join("\n") + "\n";
}

/** 書き出すファイル名の候補（例: 定例会議資料.docx と 2026-11-23 → 定例会議資料_議事録_2026-11-23.md） */
export function minutesFileName(docPath: string, date: string): string {
  const name = docPath.split("/").pop() ?? docPath;
  const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `${stem}_議事録_${date}.md`;
}
