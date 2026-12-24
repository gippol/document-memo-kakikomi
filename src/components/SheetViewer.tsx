import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import { useSheetVirtualization } from "../hooks/useSheetVirtualization";
import type { ViewerPrefs } from "../hooks/useViewerPrefs";
import type { NoteKind } from "../lib/noteMeta";
import { colName, expandMerges, formatRef, rangeQuote, rangeText, type CellRange, type Sheet, type SheetBook } from "../lib/sheet";
import { colWidthCh, computeRangeBox, rangeIntersectsWindow, ROW_HEAD_CH, type Box, type SheetMeta } from "../lib/sheetLayout";
import { clampFloatPos, DOC_ZOOM_STEPS, stepZoom } from "../lib/viewerPrefs";
import { ViewerBar } from "./ViewerBar";

export interface CellHighlight {
  id: string;
  sheet: string;
  range: CellRange;
  stale: boolean;
  /** 種類ごとにマーカーの色を変える */
  kind: NoteKind;
  /** 赤シートで隠す */
  hidden?: boolean;
}

export interface CellSelection {
  sheet: string;
  range: CellRange;
  quote: string;
}

export interface SheetViewerHandle {
  scrollToRange(sheet: string, range: CellRange): void;
  clearSelection(): void;
  /** 表示中のシート名 */
  currentSheet(): string | null;
}

interface Props {
  ref: Ref<SheetViewerHandle>;
  book: SheetBook;
  warnings: string[];
  highlights: CellHighlight[];
  activeId: string | null;
  pending: { sheet: string; range: CellRange } | null;
  onSelectionChange(sel: CellSelection | null): void;
  onAddNote(): void;
  onClickCell(sheet: string, r: number, c: number): void;
  prefs?: ViewerPrefs;
}

interface GridProps {
  tableRef: Ref<HTMLTableElement>;
  sheet: Sheet;
  meta: SheetMeta;
  rStart: number;
  rEnd: number;
  topHeight: number;
  bottomHeight: number;
}

/** 表本体。可視範囲の行だけを描画し、値や表示窓が変わらない限り再描画しない（選択・ハイライトは上に重ねて描く） */
const Grid = memo(function Grid({ tableRef, sheet, meta, rStart, rEnd, topHeight, bottomHeight }: GridProps) {
  const nCols = sheet.rows[0]?.length ?? 0;
  const { spans, covered, totalColCh } = meta;
  const visibleRows: number[] = [];
  for (let r = rStart; r <= rEnd; r++) visibleRows.push(r);

  return (
    <table ref={tableRef} className="sheet-grid" style={{ width: `${ROW_HEAD_CH + totalColCh}ch` }}>
      <colgroup>
        <col style={{ width: `${ROW_HEAD_CH}ch` }} />
        {Array.from({ length: nCols }, (_, c) => (
          <col key={c} style={{ width: `${colWidthCh(sheet.colWidths[c])}ch` }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th className="corner" />
          {Array.from({ length: nCols }, (_, c) => (
            <th key={c} data-col={c}>
              {colName(c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {topHeight > 0 && (
          <tr aria-hidden="true" className="sheet-spacer">
            <td colSpan={nCols + 1} style={{ height: topHeight }} />
          </tr>
        )}
        {visibleRows.map((r) => {
          const row = sheet.rows[r];
          return (
            <tr key={r} data-r={r}>
              <th data-row={r}>{r + 1}</th>
              {row.map((v, c) => {
                const key = `${r},${c}`;
                if (covered.has(key)) return null;
                const span = spans.get(key);
                const end = span ? span.c2 : c;
                // Excel と同じく、右隣が空なら文字列ははみ出して表示する
                const clip = v !== "" && end + 1 < nCols && (row[end + 1] !== "" || covered.has(`${r},${end + 1}`));
                const t = sheet.types[r]?.[c] ?? " ";
                return (
                  <td
                    key={c}
                    data-r={r}
                    data-c={c}
                    rowSpan={span ? span.r2 - span.r1 + 1 : undefined}
                    colSpan={span ? span.c2 - span.c1 + 1 : undefined}
                    className={`${clip || span ? "clip" : ""} ${t === "n" ? "num" : t === "b" || t === "e" ? "mid" : ""}`}
                    title={v.length > 12 || v.includes("\n") ? v : undefined}
                  >
                    {v}
                  </td>
                );
              })}
            </tr>
          );
        })}
        {bottomHeight > 0 && (
          <tr aria-hidden="true" className="sheet-spacer">
            <td colSpan={nCols + 1} style={{ height: bottomHeight }} />
          </tr>
        )}
      </tbody>
    </table>
  );
});

export function SheetViewer(props: Props) {
  const { ref, book, warnings, highlights, activeId, pending, prefs } = props;
  const zoomPct = prefs?.docZoom ?? 100;
  const paperTone = prefs?.paperTone ?? "light";
  const [sheetName, setSheetName] = useState(book.sheets[0]?.name ?? "");
  const sheet = book.sheets.find((s) => s.name === sheetName) ?? book.sheets[0];
  const [sel, setSel] = useState<{ sheet: string; anchor: { r: number; c: number }; range: CellRange } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const dragging = useRef(false);
  const cbRef = useRef(props);
  cbRef.current = props;

  const { meta, activeWindow, metrics, topHeight, bottomHeight, onScroll, scrollTo, scheduleScroll } = useSheetVirtualization({
    sheet,
    zoomPct,
    scrollRef,
    wrapRef,
    tableRef,
  });

  // 資料が更新されてシートが消えたら先頭のシートへ
  useEffect(() => {
    if (!book.sheets.some((s) => s.name === sheetName)) setSheetName(book.sheets[0]?.name ?? "");
  }, [book, sheetName]);

  // 資料が外部で更新されたら、範囲外・結合ズレになり得る選択範囲を消す
  useEffect(() => {
    setSel(null);
  }, [book]);

  useImperativeHandle(ref, () => ({
    scrollToRange(name, range) {
      if (name !== sheet?.name) {
        scheduleScroll(name, range);
        if (scrollRef.current) {
          scrollRef.current.scrollTop = 0;
          scrollRef.current.scrollLeft = 0;
        }
        setSheetName(name);
      } else scrollTo(range);
    },
    clearSelection() {
      setSel(null);
    },
    currentSheet() {
      return sheet?.name ?? null;
    },
  }));

  // 選択範囲を親へ通知
  useEffect(() => {
    if (!sel || !sheet || sel.sheet !== sheet.name) {
      cbRef.current.onSelectionChange(null);
      return;
    }
    cbRef.current.onSelectionChange({ sheet: sel.sheet, range: sel.range, quote: rangeQuote(sheet, sel.range) || `(空のセル ${formatRef(sel.range)})` });
  }, [sel, sheet]);

  useEffect(() => {
    const up = () => (dragging.current = false);
    document.addEventListener("mouseup", up);
    return () => document.removeEventListener("mouseup", up);
  }, []);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of highlights) map.set(h.sheet, (map.get(h.sheet) ?? 0) + 1);
    return map;
  }, [highlights]);

  // 表示中の行範囲に重なるハイライトだけを O(1) 座標計算で描く
  const boxes = useMemo(() => {
    if (!sheet || !metrics || metrics.sheet !== sheet) return [];
    return highlights
      .filter((h) => h.sheet === sheet.name && rangeIntersectsWindow(h.range, activeWindow))
      .map((h) => ({ h, box: computeRangeBox(h.range, sheet, metrics) }))
      .filter((x): x is { h: CellHighlight; box: Box } => x.box !== null)
      // 大きい範囲を下に、小さい範囲・アクティブを上に
      .sort((a, b) => (a.h.id === activeId ? 1 : 0) - (b.h.id === activeId ? 1 : 0) || b.box.width * b.box.height - a.box.width * a.box.height);
  }, [highlights, sheet, metrics, activeWindow, activeId]);

  if (!sheet || !meta) {
    return <div className={`flex h-full items-center justify-center bg-paper text-ink-dim ${paperTone === "dark" ? "paper-dark" : ""}`}>-- 表示できるシートがありません --</div>;
  }

  const nRows = sheet.rows.length;
  const nCols = sheet.rows[0]?.length ?? 0;

  /** マウス位置の要素から、選択の起点・終点にするセル範囲を求める */
  const targetOf = (el: Element): CellRange | null => {
    const td = el.closest<HTMLElement>("td[data-r]");
    if (td) {
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      return { r1: r, c1: c, r2: r, c2: c };
    }
    const th = el.closest<HTMLElement>("th[data-col], th[data-row]");
    if (th?.dataset.col !== undefined) {
      const c = Number(th.dataset.col);
      return { r1: 0, c1: c, r2: Math.max(0, nRows - 1), c2: c };
    }
    if (th?.dataset.row !== undefined) {
      const r = Number(th.dataset.row);
      return { r1: r, c1: 0, r2: r, c2: Math.max(0, nCols - 1) };
    }
    return null;
  };

  const select = (from: { r: number; c: number }, to: CellRange) => {
    const g = expandMerges(
      { r1: Math.min(from.r, to.r1), c1: Math.min(from.c, to.c1), r2: Math.max(from.r, to.r2), c2: Math.max(from.c, to.c2) },
      sheet.merges,
    );
    setSel({ sheet: sheet.name, anchor: from, range: g });
  };

  const pendBox = pending && pending.sheet === sheet.name ? computeRangeBox(pending.range, sheet, metrics) : null;
  const selBox = sel && sel.sheet === sheet.name ? computeRangeBox(sel.range, sheet, metrics) : null;
  const style = (b: Box) => ({ top: b.top, left: b.left, width: b.width, height: b.height });
  const floatStyle = (() => {
    if (!selBox) return null;
    const anchor = {
      top: selBox.top,
      bottom: selBox.top + selBox.height,
      left: selBox.left + Math.min(selBox.width, 240),
    };
    const sc = scrollRef.current;
    if (sc && sc.clientWidth > 0 && sc.clientHeight > 0) {
      return clampFloatPos(
        anchor,
        { scrollLeft: sc.scrollLeft, scrollTop: sc.scrollTop, clientWidth: sc.clientWidth, clientHeight: sc.clientHeight },
        undefined,
        4,
      );
    }
    return { top: anchor.bottom + 4, left: anchor.left };
  })();

  return (
    <div className={`flex h-full flex-col bg-paper text-ink ${paperTone === "dark" ? "paper-dark" : ""}`}>
      {prefs && (
        <ViewerBar
          status={sel && sel.sheet === sheet.name ? `${sheet.name}!${formatRef(sel.range)}` : sheet.name}
          zoomPct={zoomPct}
          minPct={DOC_ZOOM_STEPS[0]}
          maxPct={DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1]}
          onZoomOut={() => prefs.setDocZoom(stepZoom(zoomPct, -1, DOC_ZOOM_STEPS))}
          onZoomIn={() => prefs.setDocZoom(stepZoom(zoomPct, 1, DOC_ZOOM_STEPS))}
          onZoomReset={() => prefs.setDocZoom(100)}
          paperTone={paperTone}
          onToggleTone={prefs.togglePaperTone}
          toneTitle="シートの明るさを切り替え（明 / 暗）"
        />
      )}
      <div className="flex shrink-0 items-end gap-px overflow-x-auto border-b border-rule bg-[var(--sheet-chrome)] px-2 pt-1 font-mono text-xs">
        {book.sheets.map((s) => (
          <button
            key={s.name}
            onClick={() => {
              setSheetName(s.name);
              setSel(null);
              if (scrollRef.current) {
                scrollRef.current.scrollTop = 0;
                scrollRef.current.scrollLeft = 0;
              }
            }}
            className={`shrink-0 border border-b-0 px-3 py-0.5 ${s.name === sheet.name ? "border-rule bg-paper text-ink" : "border-transparent text-ink-dim hover:text-ink"}`}
          >
            {s.name}
            {counts.get(s.name) ? <span className="ml-1 text-[var(--sheet-count)]">({counts.get(s.name)})</span> : null}
          </button>
        ))}
        {warnings.length > 0 && (
          <details className="relative ml-auto shrink-0 pb-0.5 text-ink-dim">
            <summary className="cursor-pointer">Excel 変換情報 {warnings.length}件</summary>
            <ul className="absolute right-0 z-30 mt-1 w-[48ch] list-disc border border-rule bg-paper py-1 pl-6 pr-2 shadow">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div
        ref={scrollRef}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto outline-none"
        onScroll={onScroll}
        onKeyDown={(e) => {
          if (e.key === "Escape") setSel(null);
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && sel) {
            e.preventDefault();
            void navigator.clipboard?.writeText(rangeText(sheet, sel.range));
          }
        }}
      >
        <div
          ref={wrapRef}
          className="relative inline-block select-none"
          style={{ "--doc-zoom": String(zoomPct / 100) } as CSSProperties}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            const t = targetOf(e.target as Element);
            if (!t) return;
            e.preventDefault();
            scrollRef.current?.focus({ preventScroll: true });
            dragging.current = true;
            if (e.shiftKey && sel && sel.sheet === sheet.name) select(sel.anchor, t);
            else select({ r: t.r1, c: t.c1 }, t);
            props.onClickCell(sheet.name, t.r1, t.c1);
          }}
          onMouseOver={(e) => {
            if (!dragging.current || !sel || (e.buttons & 1) === 0) return;
            const t = targetOf(e.target as Element);
            if (t) select(sel.anchor, t);
          }}
        >
          <Grid
            tableRef={tableRef}
            sheet={sheet}
            meta={meta}
            rStart={activeWindow.rStart}
            rEnd={activeWindow.rEnd}
            topHeight={topHeight}
            bottomHeight={bottomHeight}
          />
          {boxes.map(({ h, box }) => (
            <div key={h.id} className={`cell-mark kind-${h.kind} ${h.hidden ? "sheet-hidden" : h.id === activeId ? "active" : h.stale ? "stale" : ""}`} style={style(box)} />
          ))}
          {pendBox && <div className="cell-mark pending" style={style(pendBox)} />}
          {selBox && <div className="cell-sel" style={style(selBox)} />}
          {selBox && floatStyle && (
            <button
              className="btn absolute z-30 border border-fg bg-bg font-mono text-xs shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
              style={floatStyle}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => props.onAddNote()}
            >
              + ノート (Ctrl+M)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
