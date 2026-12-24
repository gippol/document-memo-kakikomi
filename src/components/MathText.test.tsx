// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadKatex, resetKatexForTest } from "../lib/katex";
import { MathText } from "./MathText";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  resetKatexForTest();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(text: string) {
  host = document.createElement("p");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<MathText text={text} />));
  return host;
}

/** KaTeX の非同期読み込みと再描画を act 内で完了させる */
const settle = async (el: HTMLElement) => {
  await act(async () => {
    await loadKatex();
  });
  expect(el.querySelector(".katex, .math-error")).not.toBeNull();
};

describe("MathText", { timeout: 15_000 }, () => {
  it("数式の無いコメントは文字のまま", () => {
    const el = render("ふつうのメモ $5 と $10");
    expect(el.textContent).toBe("ふつうのメモ $5 と $10");
    expect(el.querySelector(".katex")).toBeNull();
  });

  it("$…$ を KaTeX で描く（前後の文字はそのまま）", async () => {
    const el = render("内積 $\\vec{a}\\cdot\\vec{b}$ を覚える");
    await settle(el);
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.querySelector(".katex-display")).toBeNull();
    expect(el.firstChild?.textContent).toBe("内積 ");
    expect(el.lastChild?.textContent).toBe(" を覚える");
  });

  it("$$…$$ は大きく出す数式。日本語の \\text も描ける", async () => {
    const el = render("$$v = \\frac{\\text{距離}}{\\text{時間}}$$");
    await settle(el);
    expect(el.querySelector(".math-display .katex-display")).not.toBeNull();
    expect(el.textContent).toContain("距離");
  });

  it("書き間違いの数式は元の文字を出し、理由を title に入れる", async () => {
    const el = render("$\\frac{1}{$");
    await settle(el);
    const err = el.querySelector(".math-error");
    expect(err?.textContent).toBe("$\\frac{1}{$");
    expect(err?.getAttribute("title")).toMatch(/^数式を表示できません: /);
  });

  it("リンク・画像の命令は描かない（trust: false）", async () => {
    const el = render("$\\href{https://example.com}{x}$ $\\includegraphics{a.png}$");
    await settle(el);
    expect(el.querySelector("a, img")).toBeNull();
  });
});
