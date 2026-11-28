import { describe, expect, it } from "vitest";
import { hasMath, splitMath } from "./math";

const t = (text: string) => ({ type: "text", text });
const m = (tex: string, raw = `$${tex}$`) => ({ type: "math", tex, display: false, raw });
const d = (tex: string, raw: string) => ({ type: "math", tex, display: true, raw });

describe("splitMath", () => {
  it("$…$ を文の中の数式として切り出す", () => {
    expect(splitMath("内積 $\\vec{a}\\cdot\\vec{b}$ を覚える")).toEqual([t("内積 "), m("\\vec{a}\\cdot\\vec{b}"), t(" を覚える")]);
  });

  it("数式の無いコメントは 1 つの文字のまま", () => {
    expect(splitMath("ふつうのメモ")).toEqual([t("ふつうのメモ")]);
    expect(splitMath("")).toEqual([]);
    expect(hasMath("ふつうのメモ")).toBe(false);
    expect(hasMath("$x$")).toBe(true);
  });

  it("お金の $ は数式にしない", () => {
    expect(splitMath("$5 と $10 の差")).toEqual([t("$5 と $10 の差")]);
    expect(splitMath("$100 and $200")).toEqual([t("$100 and $200")]);
    // 閉じる $ の直後が数字
    expect(splitMath("$x$5")).toEqual([t("$x$5")]);
    // 開く $ の直後・閉じる $ の直前が空白
    expect(splitMath("$ x$ と $x $")).toEqual([t("$ x$ と $x $")]);
    expect(splitMath("$5$ は数式")).toEqual([m("5"), t(" は数式")]);
  });

  it("\\$ はただの $（数式の中では閉じない）", () => {
    expect(splitMath("\\$x\\$ は文字")).toEqual([t("$x$ は文字")]);
    expect(splitMath("$a\\$b$")).toEqual([m("a\\$b")]);
  });

  it("$…$ は改行をまたがない", () => {
    expect(splitMath("$a\nb$")).toEqual([t("$a\nb$")]);
  });

  it("$$…$$ は大きく出す数式。前後の改行 1 つは数式の行に含める", () => {
    expect(splitMath("定義:\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n覚える")).toEqual([
      t("定義:"),
      d("\\int_0^1 x^2\\,dx = \\frac{1}{3}", "$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$"),
      t("覚える"),
    ]);
    expect(splitMath("$$\na+b\n$$")).toEqual([d("a+b", "$$\na+b\n$$")]);
  });

  it("閉じていない・中身の無い $$ は文字のまま", () => {
    expect(splitMath("$$a+b")).toEqual([t("$$a+b")]);
    expect(splitMath("$$ $$")).toEqual([t("$$ $$")]);
  });

  it("書き間違いの数式もそのまま切り出す（表示の側でエラーにする）", () => {
    expect(splitMath("$\\frac{1}{$")).toEqual([m("\\frac{1}{")]);
  });
});
