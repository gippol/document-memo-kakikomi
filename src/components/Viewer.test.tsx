// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ViewerPrefs } from "../hooks/useViewerPrefs";
import { loadKatex } from "../lib/katex";
import type { HeadingSpan } from "../lib/place";
import { Viewer, type ViewerHandle } from "./Viewer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const PREFS: ViewerPrefs = {
  docZoom: 100,
  pdfZoom: "fit",
  paperTone: "light",
  setDocZoom: () => {},
  setPdfZoom: () => {},
  togglePaperTone: () => {},
};

function renderMarkdown(content: string) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const viewerRef = createRef<ViewerHandle>();
  let readyText = "";
  let readyHeadings: HeadingSpan[] = [];
  act(() => {
    root!.render(
      <Viewer
        ref={viewerRef}
        doc={{ kind: "markdown", content, sha256: "test", encoding: "UTF-8" }}
        docAbsPath="C:/docs/sample.md"
        highlights={[]}
        activeId={null}
        pending={null}
        onTextReady={(text, _slides, _pages, headings) => {
          readyText = text;
          readyHeadings = headings;
        }}
        onSelectionChange={() => {}}
        onAddNote={() => {}}
        onClickOffset={() => {}}
        prefs={PREFS}
      />,
    );
  });
  return {
    el: host,
    viewerRef,
    getText: () => readyText,
    getHeadings: () => readyHeadings,
  };
}

const settle = async (el: HTMLElement) => {
  await act(async () => {
    await loadKatex();
  });
  expect(el.querySelector(".katex, .math-error")).not.toBeNull();
};

describe("Viewer (Markdown 数式)", { timeout: 15_000 }, () => {
  it("数式の無い状態から更新されたとき、事前読み込み済みの KaTeX を初回描画から使う", async () => {
    // まだ KaTeX 未読込の状態でマウントしたあと、document.ts と同様に事前読み込みしてから数式入りへ更新する
    const { el, viewerRef } = renderMarkdown("ふつうの文");
    expect(el.querySelector(".katex")).toBeNull();

    await loadKatex();
    act(() => {
      root!.render(
        <Viewer
          ref={viewerRef}
          doc={{ kind: "markdown", content: "式 $x^2$", sha256: "test2", encoding: "UTF-8" }}
          docAbsPath="C:/docs/sample.md"
          highlights={[]}
          activeId={null}
          pending={null}
          onTextReady={() => {}}
          onSelectionChange={() => {}}
          onAddNote={() => {}}
          onClickOffset={() => {}}
          prefs={PREFS}
        />,
      );
    });
    expect(el.querySelector(".katex")).not.toBeNull();
  });

  it("$…$・$$…$$・```math を KaTeX で描画し、TextIndex と目次が重複テキストを含まない", async () => {
    const md = [
      "# $O(n)$ の計算量",
      "",
      "内積 $\\vec{a}\\cdot\\vec{b}$ とお金 $5 と $10。",
      "",
      "$$",
      "v = \\frac{\\text{距離}}{\\text{時間}}",
      "$$",
      "",
      "```math",
      "x^2 + 1",
      "```",
      "",
      "末尾の文。",
    ].join("\n");

    const { el, viewerRef, getText, getHeadings } = renderMarkdown(md);
    await settle(el);

    expect(el.querySelectorAll(".katex").length).toBe(4);
    expect(el.querySelectorAll(".math-display .katex-display").length).toBe(2);
    // output: "html" なので MathML・annotation の重複テキストが DOM に入らない
    expect(el.querySelector(".katex-mathml")).toBeNull();
    expect(getText()).not.toContain("\\vec");
    expect(getText()).toContain("$5 と $10");
    expect(getText()).toContain("距離");
    // 見出しの数式が目次で 2 重・3 重にならない
    expect(getHeadings()[0]?.text).toBe("O(n) の計算量");

    // KaTeX 描画後に TextIndex が再構築され、後続行の行番号も正しく引ける
    const tailStart = getText().indexOf("末尾の文");
    expect(tailStart).toBeGreaterThan(0);
    expect(viewerRef.current?.locate(tailStart, tailStart + 4)).toEqual({
      lineStart: 13,
      lineEnd: 13,
      heading: "O(n) の計算量",
    });
  });

  it("書き間違いの数式は .math-error と title で示し、危険な命令は描かない", async () => {
    const { el } = renderMarkdown("$\\frac{1}{$ と $\\href{https://example.com}{x}$");
    await settle(el);

    const err = el.querySelector(".math-error");
    expect(err?.textContent).toBe("$\\frac{1}{$");
    expect(err?.getAttribute("title")).toMatch(/^数式を表示できません: /);
    expect(el.querySelector("a, img")).toBeNull();
  });

  it("数式の無い Markdown では KaTeX 要素を作らない", () => {
    const { el } = renderMarkdown("# タイトル\n\n`$x$` と $5 と $10");
    expect(el.querySelector(".katex")).toBeNull();
    expect(el.textContent).toContain("$x$");
    expect(el.textContent).toContain("$5 と $10");
  });

  it("引用内の ```math や \\\\$x$ も KaTeX で描画する", async () => {
    const { el } = renderMarkdown("> ```math\n> x^2\n> ```\n\n\\\\$y$");
    await settle(el);
    expect(el.querySelectorAll(".katex").length).toBe(2);
  });
});
