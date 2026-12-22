import { describe, expect, it } from "vitest";
import type { NotesFileEntry } from "./board";
import {
  collectAllNotes,
  countFolderNotes,
  filterFolderNotes,
  matchedInQuoteOnly,
  searchFolderNotes,
  searchResultsMarkdown,
  sortFolderNotes,
} from "./noteSearch";
import { serializeNotesFile, type Note, type NotesFile } from "./notesFile";

const anchor = (quote = "本文の引用") => ({
  type: "text" as const,
  quote,
  prefix: "",
  suffix: "",
  start: 0,
  end: quote.length,
  sourceSha256: "sha",
});

function note(id: string, patch: Partial<Note> = {}): Note {
  return {
    id,
    comment: `${id} のコメント`,
    createdAt: "2026-12-10T01:00:00.000Z",
    updatedAt: "2026-12-10T01:00:00.000Z",
    anchor: anchor(),
    ...patch,
  };
}

function entry(path: string, notes: Note[], docExists = true): NotesFileEntry {
  const file: NotesFile = { version: 1, source: { file: path }, notes, invalid: [] };
  return { path, json: serializeNotesFile(file), docExists };
}

describe("noteSearch", () => {
  const entries: NotesFileEntry[] = [
    entry("math/linear.md", [
      note("m1", { comment: "固有値 $\\lambda$ の定義", createdAt: "2026-12-01T01:00:00.000Z", author: "田中" }),
      note("mem1", {
        kind: "memorize",
        comment: "内積の公式",
        anchor: anchor("a・b = |a||b|cosθ"),
        createdAt: "2026-12-03T01:00:00.000Z",
      }),
    ]),
    entry("meeting/spec.docx", [
      note("a1", {
        kind: "action",
        comment: "API 仕様を更新する",
        assignee: "佐藤",
        due: "2026-12-20",
        createdAt: "2026-12-02T01:00:00.000Z",
      }),
      note("d1", {
        kind: "decision",
        comment: "SQLite を採用する",
        done: undefined,
        createdAt: "2026-12-05T01:00:00.000Z",
      }),
      note("a2", {
        kind: "action",
        comment: "完了済みの宿題",
        done: true,
        createdAt: "2026-12-04T01:00:00.000Z",
      }),
    ]),
    { path: "broken.md", json: "{ invalid json", docExists: true },
  ];

  it("collectAllNotes はメモ・暗記を含む全ノートを集め、読めないファイルを unreadable に記録する", () => {
    const data = collectAllNotes(entries, null);
    expect(data.items.map((i) => i.note.id)).toEqual(["m1", "mem1", "a1", "d1", "a2"]);
    expect(data.unreadable).toEqual(["broken.md"]);
  });

  it("collectAllNotes は開いている資料の未保存メモリ上のノートを優先する", () => {
    const currentFile: NotesFile = {
      version: 1,
      source: { file: "math/linear.md" },
      notes: [note("live-1", { comment: "未保存メモ" })],
      invalid: [],
    };
    const data = collectAllNotes(entries, { path: "math/linear.md", file: currentFile });
    expect(data.items.some((i) => i.note.id === "live-1")).toBe(true);
    expect(data.items.some((i) => i.note.id === "m1")).toBe(false);
  });

  it("countFolderNotes と filterFolderNotes が種類・未完了ごとに集計・絞り込みできる", () => {
    const { items } = collectAllNotes(entries, null);
    expect(countFolderNotes(items)).toEqual({
      all: 5,
      open: 1,
      memo: 1,
      decision: 1,
      action: 2,
      question: 0,
      risk: 0,
      memorize: 1,
    });
    expect(filterFolderNotes(items, "memo").map((i) => i.note.id)).toEqual(["m1"]);
    expect(filterFolderNotes(items, "memorize").map((i) => i.note.id)).toEqual(["mem1"]);
    expect(filterFolderNotes(items, "open").map((i) => i.note.id)).toEqual(["a1"]);
  });

  it("searchFolderNotes は全角・大小文字を無視し、コメント・引用・@担当・書いた人・資料名で空白区切り AND 検索できる", () => {
    const { items } = collectAllNotes(entries, null);
    expect(searchFolderNotes(items, "ａｐｉ @佐藤").map((i) => i.note.id)).toEqual(["a1"]);
    expect(searchFolderNotes(items, "田中 linear").map((i) => i.note.id)).toEqual(["m1"]);
    expect(searchFolderNotes(items, "cosθ").map((i) => i.note.id)).toEqual(["mem1"]);
    expect(searchFolderNotes(items, "sqlite").map((i) => i.note.id)).toEqual(["d1"]);
    expect(searchFolderNotes(items, "存在しない語")).toEqual([]);
  });

  it("matchedInQuoteOnly は引用側だけでヒットした語があるとき true を返す", () => {
    const { items } = collectAllNotes(entries, null);
    const mem = items.find((i) => i.note.id === "mem1")!;
    expect(matchedInQuoteOnly(mem, "cosθ")).toBe(true);
    expect(matchedInQuoteOnly(mem, "内積")).toBe(false);
    expect(matchedInQuoteOnly(mem, "")).toBe(false);
  });

  it("sortFolderNotes は新しい順・古い順・資料順で並べ替える", () => {
    const { items } = collectAllNotes(entries, null);
    expect(sortFolderNotes(items, "newest").map((i) => i.note.id)).toEqual(["d1", "a2", "mem1", "a1", "m1"]);
    expect(sortFolderNotes(items, "oldest").map((i) => i.note.id)).toEqual(["m1", "a1", "mem1", "a2", "d1"]);
    expect(sortFolderNotes(items, "doc").map((i) => i.note.id)).toEqual(["m1", "mem1", "a1", "a2", "d1"]);
  });

  it("searchResultsMarkdown は絞り込み・検索条件と結果を Markdown に出力する", () => {
    const { items } = collectAllNotes(entries, null);
    const filtered = searchFolderNotes(items, "API");
    const md = searchResultsMarkdown(filtered, new Date(2026, 11, 23), "API", "action");
    expect(md).toContain("# 全ノート検索結果（2026-12-23）");
    expect(md).toContain("- 検索: API");
    expect(md).toContain("- 絞り込み: 宿題");
    expect(md).toContain("- [ ] [宿題] API 仕様を更新する — @佐藤 〜12/20（meeting/spec.docx）");
  });
});
