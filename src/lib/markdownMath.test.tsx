// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, describe, expect, it } from "vitest";
import { hasMarkdownMath, remarkMath } from "./markdownMath";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** Viewer.tsx と同じ行番号付与プラグイン（テスト用） */
function rehypeSourceLines() {
  type HNode = {
    type: string;
    properties?: Record<string, unknown>;
    position?: { start: { line: number }; end: { line: number } };
    children?: HNode[];
  };
  const walk = (n: HNode) => {
    if (n.type === "element" && n.position) {
      n.properties = { ...n.properties, dataSl: n.position.start.line, dataEl: n.position.end.line };
    }
    n.children?.forEach(walk);
  };
  return (tree: HNode) => walk(tree);
}

function renderMd(md: string): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeSourceLines]}>
        {md}
      </ReactMarkdown>,
    );
  });
  return host;
}

describe("hasMarkdownMath", () => {
  it("数式を含む Markdown だけ true を返す", () => {
    expect(hasMarkdownMath("ふつうの文章 $5 と $10")).toBe(false);
    expect(hasMarkdownMath("内積 $\\vec{a}\\cdot\\vec{b}$")).toBe(true);
    expect(hasMarkdownMath("$$\nx^2\n$$")).toBe(true);
    expect(hasMarkdownMath("```math\nx^2\n```")).toBe(true);
    expect(hasMarkdownMath("~~~math\nx^2\n~~~")).toBe(true);
    expect(hasMarkdownMath("> ```math\n> x^2\n> ```")).toBe(true);
    expect(hasMarkdownMath("- ```math\n  x^2\n  ```")).toBe(true);
    expect(hasMarkdownMath("1. ~~~math\n   x^2\n   ~~~")).toBe(true);
    expect(hasMarkdownMath("\\\\$x$")).toBe(true);
    expect(hasMarkdownMath("\\\\$$\nx^2\n$$")).toBe(true);
    expect(hasMarkdownMath("\\\\\\$x$")).toBe(false);
    expect(hasMarkdownMath("```ts\nconst x = 1;\n```")).toBe(false);
  });
});

describe("remarkMath", () => {
  it("インライン数式の _・*・\\ が Markdown の装飾・エスケープで壊れない", () => {
    const el = renderMd("式 $a_1 + a_2 * b_1$ と $\\{x, y\\}$ と $\\vec{a}\\cdot\\vec{b}$");
    expect(el.querySelector("em")).toBeNull();
    const maths = Array.from(el.querySelectorAll<HTMLElement>("[data-math]"));
    expect(maths.map((m) => m.dataset.math)).toEqual(["a_1 + a_2 * b_1", "\\{x, y\\}", "\\vec{a}\\cdot\\vec{b}"]);
    expect(maths.every((m) => m.classList.contains("math-inline"))).toBe(true);
  });

  it("お金の $・空白付き $・改行またぎ $ は数式にしない", () => {
    const md = ["$5 と $10 の差", "", "$x$5", "", "$ x$ と $x $", "", "$a\nb$", "", "$5 と $10 の差は $y$"].join("\n");
    const el = renderMd(md);
    const maths = Array.from(el.querySelectorAll<HTMLElement>("[data-math]"));
    expect(maths.map((m) => m.dataset.math)).toEqual(["y"]);
    expect(el.textContent).toContain("$5 と $10 の差");
    expect(el.textContent).toContain("$x$5");
    expect(el.textContent).toContain("$ x$ と $x $");
  });

  it("\\$ はエスケープされ、連続する数式も正しく切り出す", () => {
    const el = renderMd("\\$x\\$ と $\\$a$ と $a$$b$");
    const maths = Array.from(el.querySelectorAll<HTMLElement>("[data-math]"));
    expect(maths.map((m) => m.dataset.math)).toEqual(["\\$a", "a", "b"]);
    expect(el.textContent).toContain("$x$ と ");
  });

  it("コードブロックとインラインコードの中の $ は数式にしない", () => {
    const el = renderMd("`$x$` と\n\n```\n$y$\n$$\nz\n$$\n```");
    expect(el.querySelector("[data-math]")).toBeNull();
    expect(el.querySelector("code")?.textContent).toBe("$x$");
  });

  it("複数行・1行・開始行続きの $$ ブロック数式を認識する", () => {
    const md = [
      "$$",
      "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
      "$$",
      "",
      "$$E = mc^2$$",
      "",
      "$$\\begin{aligned}",
      "a &= b \\\\",
      "c &= d",
      "\\end{aligned}$$",
    ].join("\n");
    const el = renderMd(md);
    const blocks = Array.from(el.querySelectorAll<HTMLElement>("div.math-display[data-math]"));
    expect(blocks.map((b) => b.dataset.math)).toEqual([
      "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
      "E = mc^2",
      "\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}",
    ]);
    // 元 Markdown の行番号が正確に保たれる
    expect(blocks.map((b) => [b.dataset.sl, b.dataset.el])).toEqual([
      ["1", "3"],
      ["5", "5"],
      ["7", "10"],
    ]);
  });

  it("段落直後に空行なしで続く $$ ブロックと、段落内の複数 $$…$$ を認識する", () => {
    const md = ["次の式:", "$$", "x = 1", "$$", "", "$$a$$ と $$b$$"].join("\n");
    const el = renderMd(md);
    const block = el.querySelector<HTMLElement>("div.math-display[data-math]");
    expect(block?.dataset.math).toBe("x = 1");
    expect(block?.dataset.sl).toBe("2");
    expect(block?.dataset.el).toBe("4");

    const inlineDisplays = Array.from(el.querySelectorAll<HTMLElement>("p span.math-display[data-math]"));
    expect(inlineDisplays.map((s) => s.dataset.math)).toEqual(["a", "b"]);
  });

  it("閉じていない・中身の無い $$ は数式にしない", () => {
    const el = renderMd("$$a + b\n\n$$ $$\n\n$$a$");
    expect(el.querySelector("[data-math]")).toBeNull();
    expect(el.textContent).toContain("$$a + b");
    expect(el.textContent).toContain("$$ $$");
    expect(el.textContent).toContain("$$a$");
  });

  it("引用・リスト・GFM テーブル内の数式を認識する", () => {
    const md = [
      "> $$",
      "> a^2 + b^2 = c^2",
      "> $$",
      "",
      "- 項目 $x_1$",
      "  $$",
      "  y = 2",
      "  $$",
      "",
      "| 式 | 意味 |",
      "| --- | --- |",
      "| $\\alpha_1$ | 係数 |",
    ].join("\n");
    const el = renderMd(md);
    expect(el.querySelector<HTMLElement>("blockquote div.math-display")?.dataset.math).toBe("a^2 + b^2 = c^2");
    expect(el.querySelector<HTMLElement>("li span.math-inline")?.dataset.math).toBe("x_1");
    expect(el.querySelector<HTMLElement>("li div.math-display")?.dataset.math).toBe("y = 2");
    expect(el.querySelector<HTMLElement>("td span.math-inline")?.dataset.math).toBe("\\alpha_1");
  });

  it("```math フェンスコードブロックを数式ブロックとして認識する", () => {
    const md = ["前文", "", "```math", "\\sum_{i=1}^n i = \\frac{n(n+1)}{2}", "```", "", "後文"].join("\n");
    const el = renderMd(md);
    const block = el.querySelector<HTMLElement>("div.math-display[data-math]");
    expect(block?.dataset.math).toBe("\\sum_{i=1}^n i = \\frac{n(n+1)}{2}");
    expect(block?.dataset.sl).toBe("3");
    expect(block?.dataset.el).toBe("5");
    expect(el.querySelector("pre")).toBeNull();
  });

  it("CRLF 改行・ブロック内の空行・末尾空白・段落内の $$ を正しく扱う", () => {
    const md = "$$\r\na = 1\r\n\r\nb = 2\r\n$$  \r\n\r\n$$c = 3$$  \r\n\r\n空の $$ $$\r\n\r\n途中 $$d = 4$$ と $e$";
    const el = renderMd(md);
    const blocks = Array.from(el.querySelectorAll<HTMLElement>("div.math-display[data-math]"));
    expect(blocks.map((b) => b.dataset.math)).toEqual(["a = 1\n\nb = 2", "c = 3"]);
    const inlines = Array.from(el.querySelectorAll<HTMLElement>("p [data-math]"));
    expect(inlines.map((s) => [s.className, s.dataset.math])).toEqual([
      ["math-display", "d = 4"],
      ["math-inline", "e"],
    ]);
    expect(el.textContent).toContain("空の $$ $$");
  });

  it("引用直後の $$ ブロックは引用外へ抜け、段落内複数行 $$ の閉じ行は段落を切らない", () => {
    const md = ["> 引用文", "$$", "x = 1", "$$", "", "途中 $$", "a = 1", "$$", "後の文"].join("\n");
    const el = renderMd(md);
    expect(el.querySelector("blockquote div.math-display")).toBeNull();
    expect(el.querySelector<HTMLElement>(":scope > div.math-display")?.dataset.math).toBe("x = 1");
    expect(el.querySelector<HTMLElement>(":scope > p span.math-display")?.dataset.math).toBe("a = 1");
    expect(el.querySelector(":scope > p")?.textContent).toContain("後の文");
  });
});
