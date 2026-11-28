import { describe, expect, it } from "vitest";
import { coveredBySheet, hiddenBySheet, toggleRevealed } from "./redSheet";

const memo = { id: "m" };
const memorize = { id: "k", kind: "memorize" as const };
const action = { id: "a", kind: "action" as const };

describe("赤シート", () => {
  it("off では何も隠さない", () => {
    expect([memo, memorize, action].some((n) => coveredBySheet(n, "off"))).toBe(false);
  });

  it("all はノートを全部、memorize は暗記だけを隠す", () => {
    expect([memo, memorize, action].map((n) => coveredBySheet(n, "all"))).toEqual([true, true, true]);
    expect([memo, memorize, action].map((n) => coveredBySheet(n, "memorize"))).toEqual([false, true, false]);
  });

  it("クリックで見せたノートは隠さない。もう一度で隠す", () => {
    let revealed: Set<string> = new Set();
    expect(hiddenBySheet(memorize, "all", revealed)).toBe(true);
    revealed = toggleRevealed(revealed, "k");
    expect(hiddenBySheet(memorize, "all", revealed)).toBe(false);
    revealed = toggleRevealed(revealed, "k");
    expect(hiddenBySheet(memorize, "all", revealed)).toBe(true);
  });
});
