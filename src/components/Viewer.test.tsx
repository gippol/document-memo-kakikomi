// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewerPrefs } from "../hooks/useViewerPrefs";
import { loadKatex, resetKatexForTest } from "../lib/katex";
import type { HeadingSpan } from "../lib/place";
import { resolveRelativeImage, Viewer, type ViewerHandle } from "./Viewer";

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

function renderMarkdown(content: string, docPath = "sample.md") {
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
        docPath={docPath}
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
    resetKatexForTest();
    const { el, viewerRef } = renderMarkdown("ふつうの文");
    expect(el.querySelector(".katex")).toBeNull();

    await loadKatex();
    act(() => {
      root!.render(
        <Viewer
          ref={viewerRef}
          doc={{ kind: "markdown", content: "式 $x^2$", sha256: "test2", encoding: "UTF-8" }}
          docPath="sample.md"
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

describe("resolveRelativeImage", () => {
  it("資料フォルダ内の相対画像を解決する", () => {
    expect(resolveRelativeImage("sample.md", "img/a.png")).toBe("img/a.png");
    expect(resolveRelativeImage("sub/doc.md", "./a.png?v=1#top")).toBe("sub/a.png");
    expect(resolveRelativeImage("sub/doc.md", "../img/%E5%9B%B31.png")).toBe("img/図1.png");
    // ファイル名に生の "%" を含む画像も表示できる
    expect(resolveRelativeImage("sample.md", "img/売上100%.png")).toBe("img/売上100%.png");
  });

  it("資料フォルダ外への移動・絶対パス・スキーム付き URL を拒否する", () => {
    expect(resolveRelativeImage("sample.md", "../secret.png")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "../../secret.png")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "%2e%2e/%2e%2e/secret.png")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "/etc/passwd")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "C:\\Windows\\win.ini")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "file:///C:/a.png")).toBeNull();
    expect(resolveRelativeImage("sub/doc.md", "data:text/html,<svg/>")).toBeNull();
  });

  it("Markdown 内のフォルダ外画像は img を生成せず、テキスト長にも影響しない", () => {
    const { el, getText } = renderMarkdown("前 ![外](../secret.png) 後", "sample.md");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector(".remote-img")?.getAttribute("data-label")).toContain("フォルダ外の画像");
    expect(getText()).toBe("前  後");
  });
});

describe("Viewer スクロール最適化 (rAF 間引き・要素キャッシュ)", () => {
  it("連続 scroll イベントを requestAnimationFrame で 1 フレーム 1 回に間引き、キャッシュした見出し要素で現在位置を更新する", () => {
    const rafQueue: FrameRequestCallback[] = [];
    let nextRafId = 0;
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return ++nextRafId;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    try {
      const { el } = renderMarkdown("# 第1章\n\n本文1\n\n# 第2章\n\n本文2\n\n# 第3章\n\n本文3");
      const sc = el.querySelector<HTMLDivElement>(".overflow-auto.bg-paper")!;
      const body = el.querySelector<HTMLDivElement>(".doc-markdown")!;
      const headings = [...body.querySelectorAll<HTMLElement>("h1")];
      expect(headings).toHaveLength(3);

      // 見出し位置をモック（第2章が画面上 1/3 より上、第3章は下）
      vi.spyOn(sc, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
      Object.defineProperty(sc, "clientHeight", { value: 600, configurable: true });
      const tops = [-400, 100, 500];
      headings.forEach((h, i) => {
        vi.spyOn(h, "getBoundingClientRect").mockReturnValue({ top: tops[i], bottom: tops[i] + 30, left: 0, right: 200, width: 200, height: 30, x: 0, y: tops[i], toJSON: () => ({}) });
      });

      const qsaSpy = vi.spyOn(body, "querySelectorAll");

      // 同じフレーム内で複数回 scroll が発火しても rAF は 1 回しか予約されない
      act(() => {
        sc.dispatchEvent(new Event("scroll"));
        sc.dispatchEvent(new Event("scroll"));
        sc.dispatchEvent(new Event("scroll"));
      });
      expect(rafSpy).toHaveBeenCalledTimes(1);
      // まだフレーム前なので同期更新されない
      expect(el.textContent).toContain("§ 第1章");

      // フレーム発火で現在見出しが更新され、querySelectorAll は呼ばれない（キャッシュ参照）
      act(() => {
        const cb = rafQueue.shift();
        cb?.(16);
      });
      expect(el.textContent).toContain("§ 第2章");
      expect(qsaSpy).not.toHaveBeenCalled();

      // 予約中の rAF が残ったままアンマウントされたら cancelAnimationFrame で掃除される
      act(() => {
        sc.dispatchEvent(new Event("scroll"));
      });
      expect(rafSpy).toHaveBeenCalledTimes(2);
      act(() => root!.unmount());
      root = null;
      expect(cancelSpy).toHaveBeenCalledWith(2);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it("見出しもスライド／ページも無い文書ではスクロール時に rAF を予約しない", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    try {
      const { el } = renderMarkdown("見出しのない本文だけ");
      const sc = el.querySelector<HTMLDivElement>(".overflow-auto.bg-paper")!;
      act(() => {
        sc.dispatchEvent(new Event("scroll"));
      });
      expect(rafSpy).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
    }
  });
});
