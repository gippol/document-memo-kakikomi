import type { NoteView } from "../components/NotesPanel";
import { formatDate, KINDS, type NoteKind } from "./noteMeta";
import { body, groupOf, indentRest, oneLine } from "./minutes";
import { kindOf, locationLabel, sortNoteViews } from "./noteViews";

export interface StudyNoteOptions {
  /** 資料のパス（フォルダからの相対パス） */
  docPath: string;
  /** 作った日 */
  today: Date;
  /** 会議の回（ある回だけを書き出すとき）。無ければ作った日 */
  meetingDate?: string;
  /** 引用（ノートを付けた資料の文言）を含める */
  includeQuotes: boolean;
  /** 覚えることを穴埋めにし、答えは最後にまとめる（印刷して赤シートの代わりに使う） */
  blanks: boolean;
}

const BLANK = "（　　　）";

/** まとめノートの節。覚えること＝暗記、わからなかったこと＝質問、ほかの種類は大事なところ */
type Section = "memorize" | "important" | "question";

const SECTION_TITLE: Record<Section, string> = {
  memorize: "覚えること",
  important: "大事なところ",
  question: "わからなかったこと",
};

const SECTION_ORDER: Section[] = ["memorize", "important", "question"];

function sectionOf(kind: NoteKind): Section {
  if (kind === "memorize") return "memorize";
  if (kind === "question") return "question";
  return "important";
}

/** 単元。議事録の議題と同じだが、PDF はページより見出しを優先する（見出しの無い PDF はページ） */
function unitOf(v: NoteView): string {
  if (v.page !== undefined && v.heading && v.status !== "orphaned" && !v.place) return v.heading;
  return groupOf(v);
}

/** 位置の表示（全体メモは見出しそのものに付いているので出さない） */
function locSuffix(v: NoteView): string {
  const loc = v.place ? null : locationLabel(v);
  return loc ? `（${loc}）` : "";
}

/** 引用の行。文言の無い全体メモ・コメントが空（本文が引用）のノートには付けない */
function quoteLines(v: NoteView, opts: StudyNoteOptions): string[] {
  if (!opts.includeQuotes || !v.note.comment.trim() || v.place) return [];
  return [`  > ${oneLine(v.note.anchor.quote)}`];
}

/**
 * 資料に付けたノートから勉強用のまとめノート（Markdown）を作る。
 * 単元（資料の見出し・スライド・ページ）ごとに「覚えること・大事なところ・わからなかったこと」に分け、どれも資料上の位置順に並べる。
 * blanks のときは覚えることを穴埋めにし、答え（ノートを付けた文言）は最後の「答え」にまとめる。
 */
export function buildStudyNote(views: NoteView[], opts: StudyNoteOptions): string {
  const sorted = sortNoteViews(views, "position");
  const name = opts.docPath.split("/").pop() ?? opts.docPath;
  const out: string[] = [`# まとめノート: ${name}`, "", `- 作成日: ${opts.meetingDate ?? formatDate(opts.today)}`, `- 資料: ${opts.docPath}`];

  if (sorted.length === 0) {
    out.push("", "（ノートなし）");
    return out.join("\n") + "\n";
  }

  // 位置順のまま、見出しが同じものをまとめる（同じ見出しが離れて出てきたら、最初に出た所へ寄せる）
  const groups = new Map<string, NoteView[]>();
  for (const v of sorted) {
    const g = unitOf(v);
    groups.set(g, [...(groups.get(g) ?? []), v]);
  }

  const answers: string[] = [];
  for (const [g, items] of groups) {
    out.push("", `## ${g}`);
    for (const section of SECTION_ORDER) {
      const list = items.filter((v) => sectionOf(kindOf(v.note)) === section);
      if (list.length === 0) continue;
      out.push("", `### ${SECTION_TITLE[section]}`, "");
      for (const v of list) out.push(...itemLines(v, section, opts, answers));
    }
  }

  if (answers.length > 0) out.push("", "## 答え", "", ...answers);
  return out.join("\n") + "\n";
}

function itemLines(v: NoteView, section: Section, opts: StudyNoteOptions, answers: string[]): string[] {
  const n = v.note;
  const comment = n.comment.trim();
  const loc = locSuffix(v);

  if (section === "memorize") {
    // 文言の無い全体メモは、コメントそのものが覚えること
    if (v.place) return [`- ${indentRest(body(v), "  ")}`];
    const quote = oneLine(n.anchor.quote);
    if (opts.blanks) {
      const no = answers.length + 1;
      answers.push(`${no}. ${quote}`);
      return [`- (${no}) ${comment ? `${indentRest(comment, "  ")} → ` : ""}${BLANK}${loc}`];
    }
    return [`- ${comment ? `${indentRest(comment, "  ")} → ` : ""}**${quote}**${loc}`];
  }

  if (section === "question") {
    const answered = n.done ? ` — ${KINDS.question.task.doneLabel}` : "";
    return [`- [${n.done ? "x" : " "}] ${indentRest(body(v), "  ")}${answered}${loc}`, ...quoteLines(v, opts)];
  }

  // メモ以外の種類（決定・宿題・リスク）は種類を添える
  const kind = kindOf(n);
  const label = kind === "memo" ? "" : `【${KINDS[kind].label}】`;
  return [`- ${label}${indentRest(body(v), "  ")}${loc}`, ...quoteLines(v, opts)];
}

/** 書き出すファイル名の候補（例: 数B_ベクトル.pdf と 2026-12-01 → 数B_ベクトル_まとめ_2026-12-01.md） */
export function studyNoteFileName(docPath: string, date: string): string {
  const name = docPath.split("/").pop() ?? docPath;
  const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `${stem}_まとめ_${date}.md`;
}
