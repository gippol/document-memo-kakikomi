import { describe, expect, it } from "vitest";
import { emptyNotesFile, parseNotesFile, serializeNotesFile, type Note } from "./notesFile";
import { cardOf, isDueCard, isReview, nextReview, setNoteReview } from "./review";

const TODAY = new Date(2026, 11, 1);

function note(n: Partial<Note> = {}): Note {
  return {
    id: "n1",
    kind: "memorize",
    comment: "内積の定義",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    anchor: { type: "text", quote: "|a||b|cosθ", prefix: "定義は ", suffix: " である", start: 0, end: 1, sourceSha256: "x" },
    ...n,
  };
}

describe("nextReview", () => {
  it("覚えたら 1 → 3 → 7 → 14 → 30 → 60 日と延ばし、60 日で止まる", () => {
    let r = nextReview(undefined, true, TODAY);
    expect(r).toEqual({ step: 0, due: "2026-12-02", last: "2026-12-01" });
    const dues = [r.due];
    for (let i = 0; i < 6; i++) {
      r = nextReview(r, true, TODAY);
      dues.push(r.due);
    }
    expect(dues).toEqual(["2026-12-02", "2026-12-04", "2026-12-08", "2026-12-15", "2026-12-31", "2027-01-30", "2027-01-30"]);
  });

  it("まだなら最初に戻し、今日もう一度出す。次に覚えたら 1 日後", () => {
    const again = nextReview({ step: 3, due: "2026-12-01", last: "2026-11-17" }, false, TODAY);
    expect(again).toEqual({ step: -1, due: "2026-12-01", last: "2026-12-01" });
    expect(nextReview(again, true, TODAY).due).toBe("2026-12-02");
  });
});

describe("isDueCard", () => {
  it("暗記だけをカードにし、新しいカードと次の日が来たカードを出す", () => {
    expect(isDueCard(note(), TODAY)).toBe(true);
    expect(isDueCard(note({ review: { step: 0, due: "2026-12-01", last: "2026-11-30" } }), TODAY)).toBe(true);
    expect(isDueCard(note({ review: { step: 1, due: "2026-12-02", last: "2026-11-29" } }), TODAY)).toBe(false);
    expect(isDueCard(note({ kind: "question" }), TODAY)).toBe(false);
  });
});

describe("cardOf", () => {
  it("問題はコメント、答えは付けた文言", () => {
    expect(cardOf(note())).toEqual({ front: "内積の定義", back: "|a||b|cosθ", frontMath: true, backMath: false });
  });

  it("コメントが無ければ前後の文言で穴埋めにする", () => {
    expect(cardOf(note({ comment: "" })).front).toBe("…定義は（　　　）である…");
  });

  it("全体メモは付け先が問題、コメントが答え", () => {
    const n = note({ comment: "a·b = |a||b|cosθ", anchor: { type: "place", scope: "heading", heading: "1. 内積", quote: "1. 内積", sourceSha256: "x" } });
    expect(cardOf(n)).toEqual({ front: "§ 1. 内積", back: "a·b = |a||b|cosθ", frontMath: false, backMath: true });
  });
});

describe("復習の記録の保存", () => {
  it("記録を付けても更新日時は変えない", () => {
    const file = { ...emptyNotesFile("a.md"), notes: [note()] };
    const review = nextReview(undefined, true, TODAY);
    const out = setNoteReview(file, "n1", review);
    expect(out.found).toBe(true);
    expect(out.file.notes[0].review).toEqual(review);
    expect(out.file.notes[0].updatedAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("暗記でないノートには付けない", () => {
    const file = { ...emptyNotesFile("a.md"), notes: [note({ kind: undefined })] };
    expect(setNoteReview(file, "n1", nextReview(undefined, true, TODAY)).found).toBe(false);
  });

  it("ノートファイルに書いて読み戻せる。壊れた記録のノートは読めないノートとして残す", () => {
    const review = { step: 2, due: "2026-12-08", last: "2026-12-01" };
    const file = { ...emptyNotesFile("a.md"), notes: [note({ review })] };
    const back = parseNotesFile(serializeNotesFile(file), "a.md");
    expect(back.notes[0].review).toEqual(review);

    const broken = JSON.parse(serializeNotesFile(file));
    broken.notes[0].review.due = "12/8";
    const parsed = parseNotesFile(JSON.stringify(broken), "a.md");
    expect(parsed.notes).toHaveLength(0);
    expect(parsed.invalid).toHaveLength(1);
  });

  it("記録の形を確かめる", () => {
    expect(isReview({ step: 0, due: "2026-12-02", last: "2026-12-01" })).toBe(true);
    expect(isReview({ step: 6, due: "2026-12-02", last: "2026-12-01" })).toBe(false);
    expect(isReview({ step: 0, due: "2026-12-02" })).toBe(false);
  });
});
