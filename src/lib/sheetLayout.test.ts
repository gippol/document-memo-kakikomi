import { describe, expect, it } from "vitest";
import type { Sheet } from "./sheet";
import {
  buildRowOffsets,
  buildSheetMeta,
  computeRangeBox,
  computeRowWindow,
  estimateRowHeights,
  expandRowWindow,
  findRowAtOffset,
  rangeIntersectsWindow,
  VIRTUAL_ROW_THRESHOLD,
  type SheetMetrics,
} from "./sheetLayout";

function makeSheet(rows: string[][], merges: Sheet["merges"] = [], colWidths: (number | undefined)[] = []): Sheet {
  return {
    name: "Sheet1",
    rows,
    types: rows.map((r) => " ".repeat(r.length)),
    merges,
    colWidths,
    truncated: false,
  };
}

describe("sheetLayout", () => {
  it("buildSheetMeta は結合セル・複数行結合・改行数を正しく集計する", () => {
    const s = makeSheet(
      [
        ["単一行", "A\nB\nC"],
        ["結合1\n2\n3\n4", "x"],
        ["", "y"],
      ],
      [{ r1: 1, c1: 0, r2: 2, c2: 0 }],
    );
    const meta = buildSheetMeta(s);
    expect(meta.spans.get("1,0")).toEqual({ r1: 1, c1: 0, r2: 2, c2: 0 });
    expect(meta.covered.has("2,0")).toBe(true);
    expect(meta.covered.has("1,0")).toBe(false);
    expect(meta.multiRowMerges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 0 }]);
    // 行 0 は 3 行テキスト、行 1 の複数行結合セルの改行は 1 行見積もりには含めない
    expect([...meta.rowLines]).toEqual([3, 1, 1]);
  });

  it("buildRowOffsets と findRowAtOffset は二分探索で正しい行番号を返す", () => {
    const heights = new Float64Array([20, 40, 20, 60]);
    const offsets = buildRowOffsets(heights);
    expect([...offsets]).toEqual([0, 20, 60, 80, 140]);
    expect(findRowAtOffset(offsets, -5)).toBe(0);
    expect(findRowAtOffset(offsets, 0)).toBe(0);
    expect(findRowAtOffset(offsets, 19.9)).toBe(0);
    expect(findRowAtOffset(offsets, 20)).toBe(1);
    expect(findRowAtOffset(offsets, 59.9)).toBe(1);
    expect(findRowAtOffset(offsets, 60)).toBe(2);
    expect(findRowAtOffset(offsets, 139)).toBe(3);
    expect(findRowAtOffset(offsets, 999)).toBe(3);
  });

  it("expandRowWindow は窓の端をまたぐ複数行結合（連鎖含む）を取り込む", () => {
    const merges = [
      { r1: 15, c1: 0, r2: 22, c2: 0 },
      { r1: 12, c1: 1, r2: 16, c2: 1 },
      { r1: 48, c1: 2, r2: 55, c2: 2 },
    ];
    expect(expandRowWindow(20, 50, 200, merges)).toEqual({ rStart: 12, rEnd: 55 });
    // 範囲外の結合セルが混ざっていても行数の範囲にクランプする
    expect(expandRowWindow(5, 10, 20, [{ r1: -2, c1: 0, r2: 99, c2: 0 }])).toEqual({ rStart: 0, rEnd: 19 });
  });

  it("computeRowWindow は小さいシートは全行、大きいシートは可視範囲＋ヒステリシスで切り出す", () => {
    const smallLines = new Uint16Array(VIRTUAL_ROW_THRESHOLD).fill(1);
    const smallOffsets = buildRowOffsets(estimateRowHeights(smallLines, 100));
    expect(computeRowWindow(VIRTUAL_ROW_THRESHOLD, smallOffsets, 0, 400, 20, [])).toEqual({
      rStart: 0,
      rEnd: VIRTUAL_ROW_THRESHOLD - 1,
    });

    const nRows = 1000;
    const heights = new Float64Array(nRows).fill(20);
    const offsets = buildRowOffsets(heights);
    const w0 = computeRowWindow(nRows, offsets, 0, 200, 20, []);
    expect(w0.rStart).toBe(0);
    expect(w0.rEnd).toBeLessThan(60);

    // 少しスクロールしただけではヒステリシスにより窓を維持する
    const w1 = computeRowWindow(nRows, offsets, 100, 200, 20, [], w0);
    expect(w1).toBe(w0);

    // 大きくスクロールすると新しい窓に移動する
    const w2 = computeRowWindow(nRows, offsets, 10_000, 200, 20, [], w0);
    expect(w2.rStart).toBeGreaterThan(450);
    expect(w2.rEnd).toBeLessThan(550);
  });

  it("computeRangeBox は実測行と仮想スクロール外の行（列選択など）・結合セルを正しく計算する", () => {
    const rows = Array.from({ length: 200 }, (_, r) => [`R${r}`, `${r}`, "z"]);
    const s = makeSheet(rows, [{ r1: 0, c1: 0, r2: 0, c2: 2 }]);
    const offsets = buildRowOffsets(new Float64Array(200).fill(20));
    const metrics: SheetMetrics = {
      sheet: s,
      zoomPct: 100,
      headerHeight: 24,
      colLeft: new Float64Array([40, 100, 180]),
      colRight: new Float64Array([100, 180, 260]),
      rowTop: new Map([
        [0, 24],
        [1, 45],
      ]),
      rowBottom: new Map([
        [0, 45],
        [1, 66],
      ]),
      rowOffsets: offsets,
    };

    // 結合セル (0,0)-(0,2)
    expect(computeRangeBox({ r1: 0, c1: 0, r2: 0, c2: 0 }, s, metrics)).toEqual({
      left: 40,
      top: 24,
      width: 220,
      height: 21,
    });

    // 仮想スクロール外の行を含む全列選択 (0,1)-(199,1)
    // 行 0 は結合セルにかかるため 0..2 列へ広がる
    expect(computeRangeBox({ r1: 0, c1: 1, r2: 199, c2: 1 }, s, metrics)).toEqual({
      left: 40,
      top: 24,
      width: 220,
      height: 24 + 200 * 20 - 24,
    });

    // 完全に画面外のセル (150,2)
    expect(computeRangeBox({ r1: 150, c1: 2, r2: 151, c2: 2 }, s, metrics)).toEqual({
      left: 180,
      top: 24 + 150 * 20,
      width: 80,
      height: 40,
    });

    // 別シートの metrics とは一致しない
    const other = makeSheet([["a"]]);
    expect(computeRangeBox({ r1: 0, c1: 0, r2: 0, c2: 0 }, other, metrics)).toBeNull();
  });

  it("rangeIntersectsWindow は描画窓との重なりを判定する", () => {
    const win = { rStart: 50, rEnd: 120 };
    expect(rangeIntersectsWindow({ r1: 10, c1: 0, r2: 49, c2: 1 }, win)).toBe(false);
    expect(rangeIntersectsWindow({ r1: 45, c1: 0, r2: 50, c2: 1 }, win)).toBe(true);
    expect(rangeIntersectsWindow({ r1: 60, c1: 0, r2: 70, c2: 1 }, win)).toBe(true);
    expect(rangeIntersectsWindow({ r1: 120, c1: 0, r2: 130, c2: 1 }, win)).toBe(true);
    expect(rangeIntersectsWindow({ r1: 121, c1: 0, r2: 150, c2: 1 }, win)).toBe(false);
  });
});
