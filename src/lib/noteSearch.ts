/**
 * フォルダ内の全ノート横断検索。
 * メモ・決定・宿題・質問・リスク・暗記のすべてを対象に、キーワード・種類で絞り込んで一覧・Markdown 出力する。
 */
import type { NoteFilter } from "../components/NotesPanel";
import { collectFolderNotes, itemText, sourceLabel, type CurrentNotes, type FolderNote, type FolderNotes, type NotesFileEntry } from "./board";
import { indentRest, taskMeta } from "./minutes";
import { formatDate, hasTask, isOpen, KIND_LABEL } from "./noteMeta";
import { kindOf, matchesFilter } from "./noteViews";

export type AllNotesData = FolderNotes<FolderNote>;

/** 並び順: 新しい順 / 古い順 / 資料順 */
export type SearchSort = "newest" | "oldest" | "doc";

/** フォルダ内のすべてのノート（メモ・暗記を含む）を集める */
export function collectAllNotes(entries: NotesFileEntry[], current: CurrentNotes | null): AllNotesData {
  return collectFolderNotes(entries, current, (i) => i);
}

/** 検索用に文字をそろえる（全角英数・半角カナの違い、大文字小文字を無視する） */
function fold(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/** 検索語のトークン一覧 */
export function queryTokens(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** 種類・未完了ごとの件数 */
export function countFolderNotes(items: FolderNote[]): Record<NoteFilter, number> {
  const c: Record<NoteFilter, number> = { all: items.length, open: 0, memo: 0, decision: 0, action: 0, question: 0, risk: 0, memorize: 0 };
  for (const i of items) {
    const kind = kindOf(i.note);
    c[kind]++;
    if (isOpen({ kind, done: i.note.done })) c.open++;
  }
  return c;
}

/** 種類・未完了で絞り込む */
export function filterFolderNotes(items: FolderNote[], filter: NoteFilter): FolderNote[] {
  return filter === "all" ? items : items.filter((i) => matchesFilter(i.note, filter));
}

function haystack(item: FolderNote): string {
  const n = item.note;
  return fold([n.comment, n.anchor.quote, n.assignee ? `@${n.assignee}` : "", n.author ?? "", n.id, item.docPath, item.where ?? ""].join("\n"));
}

/** 空白区切りのすべての語を含むノートに絞る（コメント・引用・@担当・書いた人・ID・資料名・位置） */
export function searchFolderNotes(items: FolderNote[], query: string): FolderNote[] {
  const words = queryTokens(query);
  if (words.length === 0) return items;
  return items.filter((i) => {
    const h = haystack(i);
    return words.every((w) => h.includes(w));
  });
}

/** 引用文に検索語がヒットしているか（コメントだけではヒットしない場合に引用を補足表示する判定用） */
export function matchedInQuoteOnly(item: FolderNote, query: string): boolean {
  const quote = item.note.anchor.quote.trim();
  if (!quote || !item.note.comment.trim()) return false;
  const words = queryTokens(query);
  if (words.length === 0) return false;
  const commentFold = fold(item.note.comment);
  const quoteFold = fold(quote);
  return words.some((w) => !commentFold.includes(w) && quoteFold.includes(w));
}

/** 並び替え */
export function sortFolderNotes(items: FolderNote[], order: SearchSort): FolderNote[] {
  const arr = [...items];
  if (order === "doc") {
    arr.sort((a, b) => a.docPath.localeCompare(b.docPath, "ja") || a.note.createdAt.localeCompare(b.note.createdAt));
  } else {
    const sign = order === "newest" ? -1 : 1;
    arr.sort((a, b) => sign * a.note.createdAt.localeCompare(b.note.createdAt) || a.docPath.localeCompare(b.docPath, "ja"));
  }
  return arr;
}

/** 横断検索の結果を Markdown にする */
export function searchResultsMarkdown(items: FolderNote[], today: Date, query: string, filter: NoteFilter): string {
  const out = [`# 全ノート検索結果（${formatDate(today)}）`, ""];
  if (query.trim()) out.push(`- 検索: ${query.trim()}`);
  if (filter !== "all") out.push(`- 絞り込み: ${filter === "open" ? "未完了" : KIND_LABEL[filter]}`);
  out.push(`- 全 ${items.length}件`);
  if (items.length === 0) {
    out.push("", "（該当するノートはありません）");
    return out.join("\n") + "\n";
  }
  out.push("");
  for (const i of items) {
    const n = i.note;
    const kind = kindOf(n);
    const meta = hasTask(kind) ? taskMeta(n, today) : "";
    const text = indentRest(itemText(i), "  ");
    const prefix = hasTask(kind) ? `[${n.done ? "x" : " "}] ` : "";
    out.push(`- ${prefix}[${KIND_LABEL[kind]}] ${text}${meta ? ` — ${meta}` : ""}（${sourceLabel(i)}）`);
  }
  return out.join("\n") + "\n";
}
