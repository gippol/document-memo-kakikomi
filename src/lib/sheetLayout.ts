import { expandMerges, type CellRange, type Sheet } from "./sheet";

/** この行数を超えるシートで仮想スクロールを有効にする */
export const VIRTUAL_ROW_THRESHOLD = 120;
/** 可視範囲の上下に余分に描画する行数 */
export const ROW_OVERSCAN = 24;
/** 描画端からこの行数以内に可視範囲が近づいたら描画窓を更新する */
export const ROW_RECENTER_MARGIN = 8;
/** テスト環境など clientHeight が 0 のときに使う既定の表示高さ (px) */
export const DEFAULT_VIEWPORT_HEIGHT = 600;

export const DEFAULT_COL_CH = 9;
export const ROW_HEAD_CH = 5;

export function colWidthCh(w: number | undefined): number {
  if (w === undefined || !isFinite(w)) return DEFAULT_COL_CH;
  return Math.min(60, Math.max(2, Math.round(w * 1.1)));
}

export interface SheetMeta {
  /** 結合セルの左上キー ("r,c") → 結合範囲 */
  spans: Map<string, CellRange>;
  /** 結合セルに覆われた非左上セル ("r,c") */
  covered: Set<string>;
  /** 複数行にまたがる結合セル（仮想スクロールの窓拡張に使う） */
  multiRowMerges: CellRange[];
  /** 行ごとの最大行数（改行を含むセルの高さ見積もりに使う） */
  rowLines: Uint16Array;
  /** 全列の合計幅 (ch) */
  totalColCh: number;
}

/** シートの結合情報・各行の改行数・列幅合計を 1 回だけ前計算する */
export function buildSheetMeta(sheet: Sheet): SheetMeta {
  const nRows = sheet.rows.length;
  const nCols = sheet.rows[0]?.length ?? 0;
  const spans = new Map<string, CellRange>();
  const covered = new Set<string>();
  const multiRowMerges: CellRange[] = [];

  for (const m of sheet.merges) {
    spans.set(`${m.r1},${m.c1}`, m);
    if (m.r2 > m.r1) multiRowMerges.push(m);
    for (let r = m.r1; r <= m.r2; r++) {
      for (let c = m.c1; c <= m.c2; c++) {
        if (r !== m.r1 || c !== m.c1) covered.add(`${r},${c}`);
      }
    }
  }

  const rowLines = new Uint16Array(nRows);
  for (let r = 0; r < nRows; r++) {
    const row = sheet.rows[r];
    let maxLines = 1;
    for (let c = 0; c < nCols; c++) {
      const v = row[c];
      if (!v || !v.includes("\n")) continue;
      // 複数行結合セルの改行は複数行に分散するため 1 行分の高さ見積もりには使わない
      const span = spans.get(`${r},${c}`);
      if (span && span.r2 > span.r1) continue;
      let lines = 1;
      for (let i = 0; i < v.length; i++) {
        if (v.charCodeAt(i) === 10) lines++;
      }
      if (lines > maxLines) maxLines = lines;
    }
    rowLines[r] = Math.min(maxLines, 50);
  }

  let totalColCh = 0;
  for (let c = 0; c < nCols; c++) totalColCh += colWidthCh(sheet.colWidths[c]);

  return { spans, covered, multiRowMerges, rowLines, totalColCh };
}

/** 1 行あたりの推定高さ (px) と改行 1 行分の増分 (px) */
export function baseRowMetrics(zoomPct: number): { singleRowPx: number; lineStepPx: number } {
  const zoom = zoomPct / 100;
  const lineStepPx = 13 * zoom * 1.45;
  const singleRowPx = Math.ceil(lineStepPx) + 3;
  return { singleRowPx, lineStepPx };
}

/** 各行の高さ (px) を改行数とズーム倍率から初期見積もりする */
export function estimateRowHeights(rowLines: Uint16Array, zoomPct: number, singleRowOverride?: number): Float64Array {
  const { singleRowPx, lineStepPx } = baseRowMetrics(zoomPct);
  const single = singleRowOverride && singleRowOverride > 0 ? singleRowOverride : singleRowPx;
  const heights = new Float64Array(rowLines.length);
  for (let r = 0; r < rowLines.length; r++) {
    const lines = rowLines[r] || 1;
    heights[r] = lines <= 1 ? single : single + (lines - 1) * lineStepPx;
  }
  return heights;
}

/** 行高さ配列から累積オフセット配列（長さ nRows + 1）を作る */
export function buildRowOffsets(heights: Float64Array): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  let y = 0;
  for (let r = 0; r < heights.length; r++) {
    offsets[r] = y;
    y += heights[r];
  }
  offsets[heights.length] = y;
  return offsets;
}

/** tbody 先頭からの y (px) に含まれる行番号を二分探索で求める */
export function findRowAtOffset(offsets: Float64Array, y: number): number {
  const nRows = offsets.length - 1;
  if (nRows <= 0 || y <= 0) return 0;
  if (y >= offsets[nRows]) return nRows - 1;
  let lo = 0;
  let hi = nRows - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= y) lo = mid + 1;
    else if (offsets[mid] > y) hi = mid - 1;
    else return mid;
  }
  return Math.max(0, Math.min(nRows - 1, lo));
}

export interface RowWindow {
  rStart: number;
  rEnd: number;
}

/** 複数行にまたがる結合セルが窓の端で途切れないよう、窓を結合セル全体まで広げる */
export function expandRowWindow(
  rStart: number,
  rEnd: number,
  nRows: number,
  multiRowMerges: readonly CellRange[],
): RowWindow {
  if (nRows <= 0) return { rStart: 0, rEnd: -1 };
  let s = Math.max(0, Math.min(rStart, nRows - 1));
  let e = Math.max(s, Math.min(rEnd, nRows - 1));
  for (let changed = true; changed; ) {
    changed = false;
    for (const m of multiRowMerges) {
      const mr1 = Math.max(0, Math.min(m.r1, nRows - 1));
      const mr2 = Math.max(mr1, Math.min(m.r2, nRows - 1));
      if (mr1 <= e && mr2 >= s) {
        if (mr1 < s) {
          s = mr1;
          changed = true;
        }
        if (mr2 > e) {
          e = mr2;
          changed = true;
        }
      }
    }
  }
  return { rStart: s, rEnd: e };
}

/** スクロール位置と表示高さから描画すべき行範囲を計算する（ヒステリシス付き） */
export function computeRowWindow(
  nRows: number,
  offsets: Float64Array,
  scrollTop: number,
  viewportHeight: number,
  headerHeight: number,
  multiRowMerges: readonly CellRange[],
  prev: RowWindow | null = null,
): RowWindow {
  if (nRows <= 0) return { rStart: 0, rEnd: -1 };
  if (nRows <= VIRTUAL_ROW_THRESHOLD) return { rStart: 0, rEnd: nRows - 1 };

  const vh = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const bodyTop = Math.max(0, scrollTop - headerHeight);
  const bodyBottom = bodyTop + vh;
  const visStart = findRowAtOffset(offsets, bodyTop);
  const visEnd = findRowAtOffset(offsets, bodyBottom);

  if (
    prev &&
    prev.rStart <= Math.max(0, visStart - ROW_RECENTER_MARGIN) &&
    prev.rEnd >= Math.min(nRows - 1, visEnd + ROW_RECENTER_MARGIN) &&
    prev.rEnd < nRows
  ) {
    return prev;
  }

  return expandRowWindow(
    Math.max(0, visStart - ROW_OVERSCAN),
    Math.min(nRows - 1, visEnd + ROW_OVERSCAN),
    nRows,
    multiRowMerges,
  );
}

export interface SheetMetrics {
  sheet: Sheet;
  zoomPct: number;
  headerHeight: number;
  colLeft: Float64Array;
  colRight: Float64Array;
  /** 描画中の行の実測位置（wrap 上端からの px） */
  rowTop: Map<number, number>;
  rowBottom: Map<number, number>;
  /** 全行の累積オフセット（tbody 先頭からの px） */
  rowOffsets: Float64Array;
}

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * セル範囲の描画枠を DOM 問い合わせなし（O(1) 計算）で求める。
 * 描画中の行は実測値、仮想スクロール外の行は累積オフセットを使うため、
 * 画面外にまたがる列選択・範囲選択でも正確に枠を出せる。
 */
export function computeRangeBox(range: CellRange, sheet: Sheet, metrics: SheetMetrics | null): Box | null {
  if (!metrics || metrics.sheet !== sheet || sheet.rows.length === 0) return null;
  const maxR = sheet.rows.length - 1;
  const maxC = (sheet.rows[0]?.length ?? 0) - 1;
  if (maxC < 0 || range.r1 > maxR || range.c1 > maxC) return null;

  const clamped: CellRange = {
    r1: range.r1,
    c1: range.c1,
    r2: Math.min(range.r2, maxR),
    c2: Math.min(range.c2, maxC),
  };
  const g = sheet.merges.length > 0 ? expandMerges(clamped, sheet.merges) : clamped;
  if (g.c1 >= metrics.colLeft.length || g.c2 >= metrics.colRight.length) return null;

  const left = metrics.colLeft[g.c1];
  const right = metrics.colRight[g.c2];
  const top = metrics.rowTop.get(g.r1) ?? metrics.headerHeight + metrics.rowOffsets[g.r1];
  const bottom = metrics.rowBottom.get(g.r2) ?? metrics.headerHeight + metrics.rowOffsets[g.r2 + 1];

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/** セル範囲が描画中の行範囲と重なるか */
export function rangeIntersectsWindow(range: CellRange, win: RowWindow): boolean {
  return win.rEnd >= win.rStart && range.r1 <= win.rEnd && range.r2 >= win.rStart;
}
