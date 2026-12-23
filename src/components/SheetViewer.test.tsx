// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Sheet, SheetBook } from "../lib/sheet";
import { SheetViewer, type CellSelection, type SheetViewerHandle } from "./SheetViewer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo ??= function () {};
});

function sheet(name: string, rows: string[][], merges: Sheet["merges"] = []): Sheet {
  return { name, rows, types: rows.map((r) => r.map((v) => (/^[\d,]+$/.test(v) ? "n" : " ")).join("")), merges, colWidths: [], truncated: false };
}

const BOOK: SheetBook = {
  sheets: [
    sheet(
      "予算",
      [
        ["予算案", "", ""],
        ["項目", "4月", "5月"],
        ["人件費", "1,200", "1,350"],
      ],
      [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
    ),
    sheet("日程", [["タスク"], ["設計"]]),
  ],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function mount(overrides: Partial<Parameters<typeof SheetViewer>[0]> = {}) {
  container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  const onSelectionChange = vi.fn<(s: CellSelection | null) => void>();
  const onClickCell = vi.fn();
  const ref = createRef<SheetViewerHandle>();
  act(() =>
    root.render(
      <SheetViewer
        ref={ref}
        book={BOOK}
        warnings={[]}
        highlights={[]}
        activeId={null}
        pending={null}
        onSelectionChange={onSelectionChange}
        onAddNote={() => {}}
        onClickCell={onClickCell}
        {...overrides}
      />,
    ),
  );
  return { onSelectionChange, onClickCell, ref };
}

const td = (r: number, c: number) => container.querySelector<HTMLTableCellElement>(`td[data-r="${r}"][data-c="${c}"]`)!;
const down = (el: Element, init: MouseEventInit = {}) =>
  act(() => void el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, ...init })));

afterEach(() => act(() => root.unmount()));

describe("SheetViewer", () => {
  it("列番号・行番号と結合セルを描画する", () => {
    mount();
    expect([...container.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["", "A", "B", "C"]);
    expect(td(0, 0).colSpan).toBe(3);
    expect(td(0, 1)).toBeNull();
    expect(td(2, 1).className).toContain("num");
  });

  it("クリックでセルを選択し、Shift+クリックで範囲を広げる", () => {
    const { onSelectionChange, onClickCell } = mount();
    down(td(1, 1));
    expect(onClickCell).toHaveBeenLastCalledWith("予算", 1, 1);
    expect(onSelectionChange).toHaveBeenLastCalledWith({ sheet: "予算", range: { r1: 1, c1: 1, r2: 1, c2: 1 }, quote: "4月" });
    down(td(2, 2), { shiftKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      sheet: "予算",
      range: { r1: 1, c1: 1, r2: 2, c2: 2 },
      quote: "4月 | 5月\n1,200 | 1,350",
    });
  });

  it("結合セルにかかる選択は結合セル全体になる", () => {
    const { onSelectionChange } = mount();
    down(td(1, 1));
    down(td(0, 0), { shiftKey: true });
    expect(onSelectionChange.mock.lastCall?.[0]?.range).toEqual({ r1: 0, c1: 0, r2: 1, c2: 2 });
  });

  it("列番号のクリックで列全体を選択する（結合セルにかかれば Excel と同じく広がる）", () => {
    const { onSelectionChange } = mount();
    down(container.querySelector('th[data-col="2"]')!);
    expect(onSelectionChange.mock.lastCall?.[0]?.range).toEqual({ r1: 0, c1: 0, r2: 2, c2: 2 });
    down(container.querySelector('th[data-row="2"]')!);
    expect(onSelectionChange.mock.lastCall?.[0]?.range).toEqual({ r1: 2, c1: 0, r2: 2, c2: 2 });
  });

  it("別のシートのノートへジャンプするとシートが切り替わる", () => {
    const { ref } = mount();
    act(() => ref.current!.scrollToRange("日程", { r1: 1, c1: 0, r2: 1, c2: 0 }));
    expect(td(1, 0).textContent).toBe("設計");
    expect(container.querySelector("button.bg-paper")?.textContent).toBe("日程");
  });

  it("シートのタブにノートの件数を表示する", () => {
    mount({ highlights: [{ id: "note-001", sheet: "日程", range: { r1: 1, c1: 0, r2: 1, c2: 0 }, stale: false, kind: "memo" }] });
    const tabs = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(tabs).toContain("日程(1)");
  });

  it("prefs を渡すとズーム倍率と暗い紙面トーンが反映される", () => {
    const setDocZoom = vi.fn();
    const togglePaperTone = vi.fn();
    mount({
      prefs: {
        paperTone: "dark",
        togglePaperTone,
        docZoom: 125,
        setDocZoom,
        pdfZoom: "fit",
        setPdfZoom: vi.fn(),
      },
    });
    expect(container.firstElementChild?.className).toContain("paper-dark");
    expect(container.querySelector<HTMLElement>("[style*='--doc-zoom']")?.style.getPropertyValue("--doc-zoom")).toBe("1.25");
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="拡大"]')?.click());
    expect(setDocZoom).toHaveBeenCalledWith(150);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.click());
    expect(togglePaperTone).toHaveBeenCalledTimes(1);
  });

  it("大きいシートでは行を仮想スクロールし、可視範囲のハイライトだけを描き、選択時に getBoundingClientRect を呼ばない", () => {
    const nRows = 500;
    const nCols = 8;
    const rows = Array.from({ length: nRows }, (_, r) =>
      Array.from({ length: nCols }, (_, c) => (c === 0 ? `項目${r + 1}` : `${r * nCols + c}`)),
    );
    const largeSheet = sheet("大規模", rows, [{ r1: 40, c1: 0, r2: 65, c2: 0 }]);
    const highlights = Array.from({ length: 50 }, (_, i) => ({
      id: `h-${i}`,
      sheet: "大規模",
      range: { r1: i * 10, c1: 1, r2: i * 10, c2: 2 },
      stale: false,
      kind: "memo" as const,
    }));

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    try {
      mount({ book: { sheets: [largeSheet] }, highlights });

      // 500 行すべてではなく可視範囲＋余白の行だけを描画する（結合セル 40..65 も途切れず含む）
      const renderedRows = container.querySelectorAll("tbody tr[data-r]");
      expect(renderedRows.length).toBeGreaterThan(20);
      expect(renderedRows.length).toBeLessThan(120);
      expect(container.querySelector("tbody tr.sheet-spacer")).not.toBeNull();
      expect(td(40, 0).rowSpan).toBe(26);
      // 画面外のハイライトは描画しない
      const initialMarks = container.querySelectorAll(".cell-mark").length;
      expect(initialMarks).toBeGreaterThan(0);
      expect(initialMarks).toBeLessThan(20);

      // セル選択・範囲拡張・全列選択で getBoundingClientRect を一切呼ばない
      const gbrSpy = vi.spyOn(Element.prototype, "getBoundingClientRect");
      down(td(2, 1));
      down(td(5, 3), { shiftKey: true });
      down(container.querySelector('th[data-col="2"]')!);
      expect(gbrSpy).not.toHaveBeenCalled();
      expect(container.querySelector(".cell-sel")).not.toBeNull();
      gbrSpy.mockRestore();

      // スクロールすると rAF で描画窓が下へ移動し、後半の行が表示される
      const sc = container.querySelector<HTMLDivElement>("[tabindex='0']")!;
      sc.scrollTop = 6000;
      act(() => {
        sc.dispatchEvent(new Event("scroll"));
        sc.dispatchEvent(new Event("scroll"));
      });
      // 連続スクロールでも 1 フレーム 1 回に間引かれる
      expect(rafSpy).toHaveBeenCalledTimes(1);
      act(() => {
        const cb = rafQueue.shift();
        cb?.(16);
      });
      expect(td(0, 0)).toBeNull();
      const firstVisibleRow = Number(container.querySelector<HTMLTableRowElement>("tbody tr[data-r]")!.dataset.r);
      expect(firstVisibleRow).toBeGreaterThan(200);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});
