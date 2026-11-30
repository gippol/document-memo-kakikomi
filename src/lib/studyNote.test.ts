import { describe, expect, it } from "vitest";
import type { NoteView } from "../components/NotesPanel";
import type { Note } from "./notesFile";
import { buildStudyNote, studyNoteFileName } from "./studyNote";

const TODAY = new Date(2026, 11, 1);
const opts = { docPath: "数学/数B_ベクトル.pdf", today: TODAY, includeQuotes: false, blanks: false };

let seq = 0;
function view(n: Partial<Note> & { quote?: string }, loc: Partial<NoteView> = {}): NoteView {
  seq++;
  const { quote = `引用${seq}`, ...rest } = n;
  const note: Note = {
    id: `n${seq}`,
    comment: "",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    anchor: { type: "text", quote, prefix: "", suffix: "", start: 0, end: 1, sourceSha256: "x" },
    ...rest,
  };
  return { note, status: "ok", stale: false, target: null, sortKey: seq, ...loc };
}

const sample = () => [
  view({ comment: "垂直 ⇔ 内積 0", quote: "2つのベクトルが垂直であるための条件" }, { heading: "1. 内積", page: 4 }),
  view({ kind: "memorize", comment: "内積の定義", quote: "|a||b|cosθ" }, { heading: "1. 内積", page: 3 }),
  view({ kind: "question", comment: "なぜ cosθ？" }, { heading: "1. 内積", page: 3 }),
  view({ kind: "question", comment: "成分表示の導き方\n余弦定理から出る", done: true }, { heading: "1. 内積", page: 5 }),
  view({ kind: "decision", comment: "小テストは来週" }, { heading: "2. 位置ベクトル", page: 6 }),
  view({ kind: "memorize", comment: "", quote: "内分点の公式" }, { heading: "2. 位置ベクトル", page: 7 }),
];

describe("buildStudyNote", () => {
  it("単元ごとに覚えること・大事なところ・わからなかったことに分ける", () => {
    expect(buildStudyNote(sample(), opts)).toBe(
      [
        "# まとめノート: 数B_ベクトル.pdf",
        "",
        "- 作成日: 2026-12-01",
        "- 資料: 数学/数B_ベクトル.pdf",
        "",
        "## 1. 内積",
        "",
        "### 覚えること",
        "",
        "- 内積の定義 → **|a||b|cosθ**（p.3）",
        "",
        "### 大事なところ",
        "",
        "- 垂直 ⇔ 内積 0（p.4）",
        "",
        "### わからなかったこと",
        "",
        "- [ ] なぜ cosθ？（p.3）",
        "- [x] 成分表示の導き方",
        "  余弦定理から出る — 回答済み（p.5）",
        "",
        "## 2. 位置ベクトル",
        "",
        "### 覚えること",
        "",
        "- **内分点の公式**（p.7）",
        "",
        "### 大事なところ",
        "",
        "- 【決定】小テストは来週（p.6）",
        "",
      ].join("\n"),
    );
  });

  it("穴埋めでは答えを最後にまとめ、引用も出さない", () => {
    const md = buildStudyNote(sample(), { ...opts, blanks: true, includeQuotes: true });
    expect(md).toContain("- (1) 内積の定義 → （　　　）（p.3）");
    expect(md).toContain("- (2) （　　　）（p.7）");
    expect(md).not.toContain("> |a||b|cosθ");
    expect(md.endsWith(["## 答え", "", "1. |a||b|cosθ", "2. 内分点の公式", ""].join("\n"))).toBe(true);
  });

  it("引用を含めるときは大事なところ・質問の下に添える", () => {
    const md = buildStudyNote(sample(), { ...opts, includeQuotes: true });
    expect(md).toContain("- 垂直 ⇔ 内積 0（p.4）\n  > 2つのベクトルが垂直であるための条件");
  });

  it("穴埋めでは大事なところ・質問の引用も出さない", () => {
    const md = buildStudyNote(sample(), { ...opts, blanks: true, includeQuotes: true });
    expect(md).not.toContain(">");
  });

  it("コメントの無い暗記の穴埋めは、資料の前後の文言を手がかりにする", () => {
    const v = view({ kind: "memorize", quote: "垂直" }, { heading: "1. 内積", page: 3 });
    Object.assign(v.note.anchor, { prefix: "2つのベクトルが", suffix: "であるための条件" });
    expect(buildStudyNote([v], { ...opts, blanks: true })).toContain("- (1) …2つのベクトルが（　　　）であるための条件…（p.3）");
  });

  it("全体メモの暗記も穴埋めでは隠し、答えに回す", () => {
    const v = view(
      { kind: "memorize", comment: "内積の公式", anchor: { type: "place", scope: "heading", heading: "1. 内積", quote: "1. 内積", sourceSha256: "x" } },
      { heading: "1. 内積", place: { scope: "heading", heading: "1. 内積" } },
    );
    const md = buildStudyNote([v], { ...opts, blanks: true });
    expect(md).toContain("- (1) （　　　）");
    expect(md).toContain("## 答え\n\n1. 内積の公式");
  });

  it("覚える文言は長くても省略せず、Markdown の記号を打ち消す", () => {
    const long = "あ".repeat(150);
    expect(buildStudyNote([view({ kind: "memorize", quote: long })], opts)).toContain(`**${long}**`);
    expect(buildStudyNote([view({ kind: "memorize", quote: "a*b = b*a" })], opts)).toContain(String.raw`**a\*b = b\*a**`);
  });

  it("宿題・リスクは済んだかを示す", () => {
    const md = buildStudyNote([view({ kind: "action", comment: "問題集 p.30", done: true }, { page: 6 })], opts);
    expect(md).toContain("- [x] 【宿題】問題集 p.30 — 完了（p.6）");
  });

  it("ノートが無ければその旨を書く", () => {
    expect(buildStudyNote([], opts)).toContain("（ノートなし）");
  });
});

describe("studyNoteFileName", () => {
  it("資料名と日付から付ける", () => {
    expect(studyNoteFileName("数学/数B_ベクトル.pdf", "2026-12-01")).toBe("数B_ベクトル_まとめ_2026-12-01.md");
  });
});
