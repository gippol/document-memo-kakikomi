import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CellRange, Sheet } from "../lib/sheet";
import {
  buildRowOffsets,
  buildSheetMeta,
  computeRangeBox,
  computeRowWindow,
  estimateRowHeights,
  type RowWindow,
  type SheetMeta,
  type SheetMetrics,
} from "../lib/sheetLayout";

interface Options {
  sheet: Sheet | undefined;
  zoomPct: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  wrapRef: RefObject<HTMLDivElement | null>;
  tableRef: RefObject<HTMLTableElement | null>;
}

export interface SheetVirtualization {
  meta: SheetMeta | null;
  activeWindow: RowWindow;
  metrics: SheetMetrics | null;
  topHeight: number;
  bottomHeight: number;
  onScroll(): void;
  scrollTo(range: CellRange, m?: SheetMetrics | null): void;
  scheduleScroll(sheetName: string, range: CellRange): void;
}

/**
 * Excel シートの行仮想化・DOM 実測（列幅と可視行高さの較正）・スクロール同期。
 * 選択やハイライト切替のたびに getBoundingClientRect を呼ばず、描画窓やズームの変化時だけ計測する。
 */
export function useSheetVirtualization({ sheet, zoomPct, scrollRef, wrapRef, tableRef }: Options): SheetVirtualization {
  const [resizeTick, setResizeTick] = useState(0);
  const [rowWindowState, setRowWindowState] = useState<{ sheet: Sheet | null; win: RowWindow }>({
    sheet: null,
    win: { rStart: 0, rEnd: -1 },
  });
  const [metrics, setMetrics] = useState<SheetMetrics | null>(null);

  const pendingScroll = useRef<{ sheet: string; range: CellRange } | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const metricsRef = useRef<SheetMetrics | null>(null);
  const rowHeightsRef = useRef<Float64Array>(new Float64Array(0));
  const rowOffsetsRef = useRef<Float64Array>(new Float64Array(1));
  const headerHeightRef = useRef(0);
  const calibratedRef = useRef(false);
  const layoutKeyRef = useRef<{ sheet: Sheet | null; zoomPct: number }>({ sheet: null, zoomPct: 100 });

  const meta = useMemo(() => (sheet ? buildSheetMeta(sheet) : null), [sheet]);
  const initialHeights = useMemo(() => (meta ? estimateRowHeights(meta.rowLines, zoomPct) : new Float64Array(0)), [meta, zoomPct]);
  const initialOffsets = useMemo(() => buildRowOffsets(initialHeights), [initialHeights]);

  const nRows = sheet?.rows.length ?? 0;
  const activeWindow = useMemo<RowWindow>(() => {
    if (!sheet || !meta) return { rStart: 0, rEnd: -1 };
    if (rowWindowState.sheet === sheet) return rowWindowState.win;
    return computeRowWindow(nRows, initialOffsets, 0, 0, 0, meta.multiRowMerges);
  }, [sheet, meta, nRows, rowWindowState, initialOffsets]);
  const activeWindowRef = useRef(activeWindow);
  activeWindowRef.current = activeWindow;

  const scrollTo = useCallback(
    (g: CellRange, m: SheetMetrics | null = metricsRef.current) => {
      const sc = scrollRef.current;
      if (!sc || !sheet) return;
      const box = computeRangeBox(g, sheet, m);
      if (!box) return;
      sc.scrollTo({ top: Math.max(0, box.top - sc.clientHeight / 3), left: Math.max(0, box.left - sc.clientWidth / 4), behavior: "smooth" });
    },
    [sheet, scrollRef],
  );

  const scheduleScroll = useCallback((sheetName: string, range: CellRange) => {
    pendingScroll.current = { sheet: sheetName, range };
  }, []);

  // 表の描画後・表示窓移動・サイズ変更・ズーム変更時に、列位置と可視行の実測位置だけを取得する
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const table = tableRef.current;
    const sc = scrollRef.current;
    if (!wrap || !table || !sheet || !meta) return;

    if (layoutKeyRef.current.sheet !== sheet || layoutKeyRef.current.zoomPct !== zoomPct) {
      rowHeightsRef.current = new Float64Array(initialHeights);
      rowOffsetsRef.current = initialOffsets;
      calibratedRef.current = false;
      layoutKeyRef.current = { sheet, zoomPct };
    }
    const oldTopHeight = activeWindow.rStart > 0 ? rowOffsetsRef.current[activeWindow.rStart] : 0;

    const wrapRect = wrap.getBoundingClientRect();
    const nCols = sheet.rows[0]?.length ?? 0;
    const colLeft = new Float64Array(nCols);
    const colRight = new Float64Array(nCols);
    const headerHeight = table.tHead ? table.tHead.getBoundingClientRect().height : 0;
    const ths = table.tHead?.querySelectorAll<HTMLElement>("th[data-col]");
    if (ths) {
      for (const th of ths) {
        const c = Number(th.dataset.col);
        if (c >= 0 && c < nCols) {
          const r = th.getBoundingClientRect();
          colLeft[c] = r.left - wrapRect.left;
          colRight[c] = r.right - wrapRect.left;
        }
      }
    }

    const rowTop = new Map<number, number>();
    const rowBottom = new Map<number, number>();
    const tbody = table.tBodies[0];
    let heightsChanged = false;
    const measured: { r: number; h: number }[] = [];
    if (tbody) {
      for (const tr of tbody.rows) {
        const attr = tr.dataset.r;
        if (attr === undefined) continue;
        const r = Number(attr);
        const rect = tr.getBoundingClientRect();
        rowTop.set(r, rect.top - wrapRect.top);
        rowBottom.set(r, rect.bottom - wrapRect.top);
        if (rect.height > 0) measured.push({ r, h: rect.height });
      }
    }

    // 初回に実測した 1 行セルの高さで全行の見積もりを較正する
    if (!calibratedRef.current && measured.length > 0) {
      const sample = measured.find((m) => meta.rowLines[m.r] === 1);
      if (sample) {
        rowHeightsRef.current = estimateRowHeights(meta.rowLines, zoomPct, sample.h);
        calibratedRef.current = true;
        heightsChanged = true;
      }
    }
    for (const m of measured) {
      if (Math.abs(rowHeightsRef.current[m.r] - m.h) > 0.5) {
        rowHeightsRef.current[m.r] = m.h;
        heightsChanged = true;
      }
    }
    if (heightsChanged) {
      rowOffsetsRef.current = buildRowOffsets(rowHeightsRef.current);
      // ズーム変更などで描画窓より上の行高さが較正された場合、次フレームの topHeight 変化分だけ
      // 実測座標とスクロール位置を補正してガタつきと 1 フレームのズレを防ぐ
      const newTopHeight = activeWindow.rStart > 0 ? rowOffsetsRef.current[activeWindow.rStart] : 0;
      const delta = newTopHeight - oldTopHeight;
      if (delta !== 0) {
        for (const [r, top] of rowTop) rowTop.set(r, top + delta);
        for (const [r, bottom] of rowBottom) rowBottom.set(r, bottom + delta);
        if (sc) sc.scrollTop = Math.max(0, sc.scrollTop + delta);
      }
    }

    headerHeightRef.current = headerHeight;
    const fresh: SheetMetrics = {
      sheet,
      zoomPct,
      headerHeight,
      colLeft,
      colRight,
      rowTop,
      rowBottom,
      rowOffsets: rowOffsetsRef.current,
    };
    metricsRef.current = fresh;
    setMetrics(fresh);

    const p = pendingScroll.current;
    if (p && p.sheet === sheet.name) {
      pendingScroll.current = null;
      scrollTo(p.range, fresh);
    } else if (sc) {
      const nextWin = computeRowWindow(
        sheet.rows.length,
        rowOffsetsRef.current,
        sc.scrollTop,
        sc.clientHeight,
        headerHeight,
        meta.multiRowMerges,
        activeWindowRef.current,
      );
      if (nextWin.rStart !== activeWindowRef.current.rStart || nextWin.rEnd !== activeWindowRef.current.rEnd) {
        setRowWindowState({ sheet, win: nextWin });
      }
    }
  }, [sheet, meta, zoomPct, initialHeights, initialOffsets, activeWindow.rStart, activeWindow.rEnd, resizeTick, scrollTo, scrollRef, wrapRef, tableRef]);

  // 表や表示枠のリサイズを検知してレイアウトを再計測する
  useEffect(() => {
    const table = tableRef.current;
    const sc = scrollRef.current;
    if (!table && !sc) return;
    const ro = new ResizeObserver(() => setResizeTick((t) => t + 1));
    if (table) ro.observe(table);
    if (sc) ro.observe(sc);
    return () => ro.disconnect();
  }, [sheet, tableRef, scrollRef]);

  // スクロール時の表示窓更新を requestAnimationFrame で 1 フレーム 1 回に間引く
  const syncWindowRef = useRef<() => void>(() => {});
  syncWindowRef.current = () => {
    const sc = scrollRef.current;
    if (!sc || !sheet || !meta) return;
    const next = computeRowWindow(
      sheet.rows.length,
      rowOffsetsRef.current,
      sc.scrollTop,
      sc.clientHeight,
      headerHeightRef.current,
      meta.multiRowMerges,
      activeWindowRef.current,
    );
    if (next.rStart !== activeWindowRef.current.rStart || next.rEnd !== activeWindowRef.current.rEnd) {
      setRowWindowState({ sheet, win: next });
    }
  };

  const onScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      syncWindowRef.current();
    });
  }, []);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    },
    [],
  );

  const activeOffsets = metrics && metrics.sheet === sheet && metrics.zoomPct === zoomPct ? metrics.rowOffsets : initialOffsets;
  const topHeight = activeWindow.rStart > 0 ? activeOffsets[activeWindow.rStart] : 0;
  const bottomHeight = activeWindow.rEnd >= 0 && activeWindow.rEnd < nRows - 1 ? Math.max(0, activeOffsets[nRows] - activeOffsets[activeWindow.rEnd + 1]) : 0;

  return { meta, activeWindow, metrics, topHeight, bottomHeight, onScroll, scrollTo, scheduleScroll };
}
