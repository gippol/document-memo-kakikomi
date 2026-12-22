import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { LS_KEYS, lsGet, lsSet } from "../lib/storage";

/** 資料とノートの配置: side = 左右, stack = 上下 */
export type Layout = "side" | "stack";

/** ノート欄の既定サイズ（side: 幅, stack: 高さ, px） */
const PANE_DEFAULT: Record<Layout, number> = { side: 380, stack: 280 };
export const PANE_MIN = 160;

/** 左のファイル一覧の既定幅・最小幅・最大幅（px） */
const TREE_DEFAULT = 240;
export const TREE_MIN = 160;
export const TREE_MAX = 520;

function readPaneSize(l: Layout): number {
  const v = Number(lsGet(LS_KEYS.paneSize(l)));
  return Number.isFinite(v) && v >= PANE_MIN ? v : PANE_DEFAULT[l];
}

function readTreeWidth(): number {
  const v = Number(lsGet(LS_KEYS.treeWidth));
  return Number.isFinite(v) && v >= TREE_MIN && v <= TREE_MAX ? v : TREE_DEFAULT;
}

/** 資料・ファイル一覧・ノート欄の配置と、境界線のドラッグによるサイズ変更 */
export function usePaneLayout() {
  const [layout, setLayout] = useState<Layout>(() => (lsGet(LS_KEYS.layout) === "stack" ? "stack" : "side"));
  const [paneSize, setPaneSize] = useState<Record<Layout, number>>(() => ({
    side: readPaneSize("side"),
    stack: readPaneSize("stack"),
  }));
  const [treeWidth, setTreeWidth] = useState<number>(() => readTreeWidth());
  /** 資料とノート欄を囲む要素（ドラッグ時の大きさの基準） */
  const splitRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const toggleLayout = () => {
    const next: Layout = layout === "side" ? "stack" : "side";
    lsSet(LS_KEYS.layout, next);
    setLayout(next);
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const box = splitRef.current?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    cleanupRef.current?.();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    handle.setPointerCapture(pointerId);
    const l = layout;
    let size = paneSize[l];
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const total = l === "side" ? box.width : box.height;
      const raw = l === "side" ? box.right - ev.clientX : box.bottom - ev.clientY;
      const max = Math.max(PANE_MIN, total - PANE_MIN);
      size = Math.round(Math.max(PANE_MIN, Math.min(raw, max)));
      setPaneSize((p) => ({ ...p, [l]: size }));
    };
    const cleanup = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      handle.removeEventListener("lostpointercapture", onEnd);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      lsSet(LS_KEYS.paneSize(l), String(size));
    };
    cleanupRef.current = cleanup;
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
    handle.addEventListener("lostpointercapture", onEnd);
  };

  const startTreeResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const parent = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!parent) return;
    e.preventDefault();
    cleanupRef.current?.();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    handle.setPointerCapture(pointerId);
    const reserve = layout === "side" ? PANE_MIN * 2 : PANE_MIN;
    let width = treeWidth;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const raw = ev.clientX - parent.left;
      const max = Math.min(TREE_MAX, Math.max(TREE_MIN, parent.width - reserve));
      width = Math.round(Math.max(TREE_MIN, Math.min(raw, max)));
      setTreeWidth(width);
    };
    const cleanup = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      handle.removeEventListener("lostpointercapture", onEnd);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      lsSet(LS_KEYS.treeWidth, String(width));
    };
    cleanupRef.current = cleanup;
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
    handle.addEventListener("lostpointercapture", onEnd);
  };

  return { layout, toggleLayout, paneSize: paneSize[layout], treeWidth, splitRef, startResize, startTreeResize };
}
