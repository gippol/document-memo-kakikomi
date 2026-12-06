import { describe, expect, it } from "vitest";
import {
  applyShorthand,
  daysLate,
  doneAtLabel,
  fieldsPatch,
  hasTask,
  isOverdue,
  KINDS,
  NOTE_KINDS,
  TASK_KINDS,
  withKind,
  nextDoneAt,
  normalizeFields,
  parseDue,
  priorityRank,
  sameFields,
  type NoteFields,
} from "./noteMeta";

const TODAY = new Date(2026, 10, 23); // 2026-11-23
const memo = (comment: string): NoteFields => ({ kind: "memo", comment });

describe("種類の表", () => {
  it("宿題・質問の決まりがあるのは TaskKind の種類だけ", () => {
    expect(TASK_KINDS).toEqual(["action", "question", "risk"]);
    expect(NOTE_KINDS.filter((k) => KINDS[k].task !== undefined)).toEqual(TASK_KINDS);
    expect(hasTask("memo")).toBe(false);
    expect(hasTask("decision")).toBe(false);
  });

  it("記法の語は種類どうしでかぶらず、小文字で書く", () => {
    const words = NOTE_KINDS.flatMap((k) => KINDS[k].words);
    expect(new Set(words).size).toBe(words.length);
    for (const w of words) expect(w).toBe(w.toLowerCase());
  });

  it("表の記法で種類を読み取れる", () => {
    for (const k of NOTE_KINDS) {
      for (const w of KINDS[k].words) expect(applyShorthand(memo(`/${w} 内容`), TODAY).kind).toBe(k);
    }
  });
});

describe("parseDue", () => {
  it("月/日は今年（半年以上前になるなら来年）", () => {
    expect(parseDue("12/1", TODAY)).toBe("2026-12-01");
    expect(parseDue("11/20", TODAY)).toBe("2026-11-20");
    expect(parseDue("1/15", TODAY)).toBe("2027-01-15");
  });

  it("年付き・全角・相対指定", () => {
    expect(parseDue("2027/2/3", TODAY)).toBe("2027-02-03");
    expect(parseDue("2027-02-03", TODAY)).toBe("2027-02-03");
    expect(parseDue("１２／１", TODAY)).toBe("2026-12-01");
    expect(parseDue("今日", TODAY)).toBe("2026-11-23");
    expect(parseDue("明日", TODAY)).toBe("2026-11-24");
    expect(parseDue("+10", TODAY)).toBe("2026-12-03");
  });

  it("存在しない日付・日付でない文字は null", () => {
    expect(parseDue("2/30", TODAY)).toBeNull();
    expect(parseDue("13/1", TODAY)).toBeNull();
    expect(parseDue("重要", TODAY)).toBeNull();
  });
});

describe("applyShorthand", () => {
  it("先頭の記法から種類・担当者・期限を読み取り、コメントから取り除く", () => {
    expect(applyShorthand(memo("/宿 @田中 !12/1 見積もりを再提出"), TODAY)).toEqual({
      kind: "action",
      comment: "見積もりを再提出",
      assignee: "田中",
      due: "2026-12-01",
    });
    expect(applyShorthand(memo("/決 予算は案Bで進める"), TODAY)).toEqual({ kind: "decision", comment: "予算は案Bで進める" });
    expect(applyShorthand(memo("/q 前回の数字の根拠は?"), TODAY)).toMatchObject({ kind: "question" });
  });

  it("全角の記号でもよい", () => {
    expect(applyShorthand(memo("／質　＠佐藤 根拠は？"), TODAY)).toEqual({ kind: "question", comment: "根拠は？", assignee: "佐藤" });
  });

  it("担当者・期限だけ書くと宿題になる", () => {
    expect(applyShorthand(memo("@田中 確認する"), TODAY)).toMatchObject({ kind: "action", assignee: "田中" });
  });

  it("記法でない語が出たらそこから後はコメント", () => {
    expect(applyShorthand(memo("/決 期限は !12/1 にする"), TODAY)).toEqual({ kind: "decision", comment: "期限は !12/1 にする" });
    expect(applyShorthand(memo("/不明 メモ"), TODAY)).toEqual(memo("/不明 メモ"));
    expect(applyShorthand(memo("普通のメモ"), TODAY)).toEqual(memo("普通のメモ"));
  });

  it("改行の後もコメントとして残す", () => {
    expect(applyShorthand(memo("/決\n1行目\n2行目"), TODAY)).toEqual({ kind: "decision", comment: "1行目\n2行目" });
  });

  it("書かなかった項目は元の値のまま", () => {
    const f: NoteFields = { kind: "action", comment: "!12/5 延期", assignee: "田中", due: "2026-12-01" };
    expect(applyShorthand(f, TODAY)).toEqual({ ...f, comment: "延期", due: "2026-12-05" });
  });
});

describe("優先度", () => {
  it("/高 /中 /低 で優先度を付ける（全角の ／ でもよい）", () => {
    expect(applyShorthand({ kind: "action", comment: "/高 @田中 見積" }, TODAY)).toEqual({
      kind: "action",
      comment: "見積",
      assignee: "田中",
      priority: "high",
    });
    expect(applyShorthand(memo("／低 あとで"), TODAY)).toMatchObject({ comment: "あとで", priority: "low" });
  });

  it("優先度だけ書いたメモは宿題とみなす。決定には付けない", () => {
    expect(applyShorthand(memo("/中 確認"), TODAY)).toMatchObject({ kind: "action", priority: "medium" });
    expect(normalizeFields({ kind: "decision", comment: "x", priority: "high" })).toEqual({ kind: "decision", comment: "x" });
    expect(normalizeFields({ kind: "question", comment: "x", priority: "low" })).toEqual({ kind: "question", comment: "x", priority: "low" });
  });

  it("並べ替えは 高 → 中・なし → 低", () => {
    expect(priorityRank("high")).toBeLessThan(priorityRank("medium"));
    expect(priorityRank(undefined)).toBe(priorityRank("medium"));
    expect(priorityRank("low")).toBeGreaterThan(priorityRank(undefined));
  });

  it("sameFields は優先度の違いも見る", () => {
    expect(sameFields({ kind: "action", comment: "x" }, { kind: "action", comment: "x", priority: "high" })).toBe(false);
  });
});

describe("完了の記録", () => {
  // 時差があっても同じ日になる時刻（UTC 03:00 = JST 12:00）
  const AT = "2026-12-03T03:00:00.000Z";

  it("完了にしたときだけ日時を記録し、完了のままなら前の値を保つ。未完了に戻すと消す", () => {
    expect(nextDoneAt({}, true, AT)).toBe(AT);
    expect(nextDoneAt({ done: true, doneAt: "2026-12-01T00:00:00.000Z" }, true, AT)).toBe("2026-12-01T00:00:00.000Z");
    // 記録を始める前に完了にしたノートは、いつ完了したか分からないので記録しない
    expect(nextDoneAt({ done: true }, true, AT)).toBeUndefined();
    expect(nextDoneAt({ done: true, doneAt: AT }, false, AT)).toBeUndefined();
    expect(nextDoneAt({ done: true, doneAt: AT }, undefined, AT)).toBeUndefined();
  });

  it("期限を過ぎてから完了にした日数", () => {
    expect(daysLate("2026-12-01", AT)).toBe(2);
    expect(daysLate("2026-12-03", AT)).toBe(0);
    expect(daysLate("2026-12-10", AT)).toBe(0);
    expect(daysLate(undefined, AT)).toBe(0);
    expect(daysLate("2026-12-01", undefined)).toBe(0);
    expect(daysLate("2026-12-01", "壊れた値")).toBe(0);
  });

  it("完了日の表示", () => {
    expect(doneAtLabel(AT, TODAY)).toBe("12/3");
    expect(doneAtLabel(undefined, TODAY)).toBeNull();
    expect(doneAtLabel("壊れた値", TODAY)).toBeNull();
  });
});

describe("normalizeFields / fieldsPatch", () => {
  it("メモ・決定は担当者・期限・完了状態を持たない", () => {
    expect(normalizeFields({ kind: "decision", comment: "x", assignee: "田中", due: "2026-12-01", done: true })).toEqual({
      kind: "decision",
      comment: "x",
    });
  });

  it("空の担当者・不正な期限を落とす", () => {
    expect(normalizeFields({ kind: "action", comment: "x", assignee: "  ", due: "2026-02-30", done: false })).toEqual({
      kind: "action",
      comment: "x",
    });
  });

  it("メモは kind を書かない", () => {
    expect(fieldsPatch(memo("x"))).toEqual({ kind: undefined, comment: "x", assignee: undefined, due: undefined, done: undefined });
  });

  it("sameFields は正規化してから比べる", () => {
    expect(sameFields({ kind: "action", comment: "x", done: false }, { kind: "action", comment: "x" })).toBe(true);
    expect(sameFields({ kind: "action", comment: "x" }, { kind: "question", comment: "x" })).toBe(false);
  });
});

describe("isOverdue", () => {
  it("期限を過ぎた未完了の宿題・質問だけ", () => {
    expect(isOverdue({ kind: "action", due: "2026-11-22" }, TODAY)).toBe(true);
    expect(isOverdue({ kind: "action", due: "2026-11-23" }, TODAY)).toBe(false);
    expect(isOverdue({ kind: "action", due: "2026-11-22", done: true }, TODAY)).toBe(false);
    expect(isOverdue({ kind: "decision", due: "2026-11-22" }, TODAY)).toBe(false);
  });
});

describe("リスク", () => {
  const risk = (comment: string): NoteFields => applyShorthand(memo(comment), TODAY);

  it("/リ で種類、/大 /中 /小 で影響", () => {
    expect(risk("/リ @佐藤 /大 サーバーが止まるかも")).toMatchObject({ kind: "risk", assignee: "佐藤", impact: "high", comment: "サーバーが止まるかも" });
    expect(risk("/リスク /小 x")).toMatchObject({ kind: "risk", impact: "low" });
    expect(risk("/リ /中 x")).toMatchObject({ kind: "risk", impact: "medium" });
    expect(risk("/リ /中 x").priority).toBeUndefined();
  });

  it("種類を書かずに /大 /小 だけ書いたらリスク、/高 /低 だけなら宿題", () => {
    expect(risk("/大 停電のおそれ")).toMatchObject({ kind: "risk", impact: "high" });
    expect(risk("/高 見積もり")).toMatchObject({ kind: "action", priority: "high" });
  });

  it("種類に合わせて読み替える（/リ /高 は影響 大、/宿 /大 は優先度 高）", () => {
    const r = risk("/リ /高 x");
    expect(r).toMatchObject({ kind: "risk", impact: "high" });
    expect(r.priority).toBeUndefined();
    const a = risk("/宿 /大 x");
    expect(a).toMatchObject({ kind: "action", priority: "high" });
    expect(a.impact).toBeUndefined();
  });

  it("リスクは優先度でなく影響を持つ（正規化）", () => {
    expect(normalizeFields({ kind: "risk", comment: "x", impact: "low", done: true })).toEqual({ kind: "risk", comment: "x", impact: "low", done: true });
    expect(normalizeFields({ kind: "action", comment: "x", priority: "low", impact: "high" })).toEqual({ kind: "action", comment: "x", priority: "low" });
    // 種類だけ変えたときは、もう一方を引き継ぐ
    expect(normalizeFields({ kind: "risk", comment: "x", priority: "high" })).toEqual({ kind: "risk", comment: "x", impact: "high" });
    expect(normalizeFields({ kind: "memo", comment: "x", impact: "high" })).toEqual({ kind: "memo", comment: "x" });
  });

  it("種類のボタンで宿題 ⇔ リスクにすると、優先度の高 ⇔ 影響の大を引き継ぐ", () => {
    const r = withKind({ kind: "action", comment: "x", priority: "high" }, "risk");
    expect(r).toMatchObject({ kind: "risk", impact: "high" });
    expect(r.priority).toBeUndefined();
    const a = withKind(r, "action");
    expect(a).toMatchObject({ kind: "action", priority: "high" });
    expect(a.impact).toBeUndefined();
    // メモにしても値は残す（戻したときのため。保存時に正規化で落とす）
    expect(withKind(r, "memo")).toMatchObject({ kind: "memo", impact: "high" });
  });

  it("影響の変更も sameFields で分かる", () => {
    const f: NoteFields = { kind: "risk", comment: "x", impact: "high" };
    expect(sameFields(f, { ...f, impact: "low" })).toBe(false);
    expect(fieldsPatch(f)).toMatchObject({ kind: "risk", impact: "high", priority: undefined });
  });
});

describe("暗記", () => {
  it("/暗 で種類が暗記になる。担当・期限は付かない", () => {
    expect(applyShorthand(memo("/暗 ベクトルの内積の定義"), TODAY)).toEqual({ kind: "memorize", comment: "ベクトルの内積の定義" });
    expect(hasTask("memorize")).toBe(false);
  });
});

describe("parseDue / applyShorthand のエッジケース", () => {
  it("月末基準でも半年前の計算が翌月にずれず、閏年の 2/29 も翌年として解決できる", () => {
    const aug31 = new Date(2026, 7, 31);
    expect(parseDue("3/1", aug31)).toBe("2026-03-01");
    expect(parseDue("2/28", aug31)).toBe("2026-02-28");
    expect(parseDue("2/27", aug31)).toBe("2027-02-27");
    const sep1 = new Date(2027, 8, 1);
    expect(parseDue("2/29", sep1)).toBe("2028-02-29");
  });

  it("メモへ切り替えた後に元の担当者と同じ @担当 を書いても宿題へ昇格する", () => {
    const backToMemo = withKind({ kind: "action", comment: "@田中 確認する", assignee: "田中" }, "memo");
    expect(applyShorthand(backToMemo, TODAY)).toMatchObject({ kind: "action", assignee: "田中", comment: "確認する" });
  });
});
