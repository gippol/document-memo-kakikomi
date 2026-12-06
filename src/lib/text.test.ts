import { describe, expect, it } from "vitest";
import { safeSliceEnd, safeSliceStart, safeTruncate } from "./text";

const hasLoneSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe("サロゲートペアを割らない切り出し", () => {
  it("safeSliceStart は境界に絵文字・サロゲートペア漢字が掛かっても孤立サロゲートを作らない", () => {
    const s = "ab📌cd𠮷e";
    for (let max = 0; max <= s.length + 1; max++) {
      const out = safeSliceStart(s, max);
      expect(hasLoneSurrogate(out)).toBe(false);
      expect(out.length).toBeLessThanOrEqual(max);
    }
    expect(safeSliceStart("ab📌cd", 3)).toBe("ab");
    expect(safeSliceStart("ab📌cd", 4)).toBe("ab📌");
  });

  it("safeSliceEnd は末尾からの切り出しでも孤立サロゲートを作らない", () => {
    const s = "ab📌cd𠮷e";
    for (let max = 0; max <= s.length + 1; max++) {
      const out = safeSliceEnd(s, max);
      expect(hasLoneSurrogate(out)).toBe(false);
      expect(out.length).toBeLessThanOrEqual(max);
    }
    expect(safeSliceEnd("ab📌cd", 3)).toBe("cd");
    expect(safeSliceEnd("ab📌cd", 4)).toBe("📌cd");
  });

  it("safeTruncate は上限を超えたときだけ省略記号を付け、サロゲートペアを割らない", () => {
    expect(safeTruncate("ab📌cd", 3)).toBe("ab…");
    expect(safeTruncate("ab📌cd", 4)).toBe("ab📌…");
    expect(safeTruncate("ab📌", 4)).toBe("ab📌");
  });
});
