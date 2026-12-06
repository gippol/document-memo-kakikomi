/** ビューアの表示設定（ズーム・紙面トーン）とフローティングボタン位置の計算 */

export type PaperTone = "light" | "dark";
export type PdfZoom = "fit" | number;

/** 文書・スライド・表の手動ズーム段階（%） */
export const DOC_ZOOM_STEPS = [75, 85, 90, 100, 110, 125, 150, 175, 200] as const;
/** PDF の手動ズーム段階（%） */
export const PDF_ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250] as const;

/** PDF の 100% 表示の基準倍率（72pt = 96px） */
export const PDF_BASE_SCALE = 96 / 72;
export const PDF_MIN_SCALE = 0.4;
export const PDF_FIT_MAX_SCALE = 2.5;
export const PDF_MAX_SCALE = 3.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parsePaperTone(raw: string | null): PaperTone {
  return raw === "dark" ? "dark" : "light";
}

export function parseDocZoom(raw: string | null): number {
  if (!raw || !raw.trim()) return 100;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 100;
  return clamp(Math.round(n), DOC_ZOOM_STEPS[0], DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1]);
}

export function parsePdfZoom(raw: string | null): PdfZoom {
  if (!raw || !raw.trim() || raw === "fit") return "fit";
  const n = Number(raw);
  if (!Number.isFinite(n)) return "fit";
  return clamp(Math.round(n), PDF_ZOOM_STEPS[0], PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]);
}

/** 現在の表示倍率（%）から 1 段階拡大または縮小した値を返す */
export function stepZoom(currentPct: number, dir: -1 | 1, steps: readonly number[]): number {
  if (dir === 1) {
    const next = steps.find((s) => s > currentPct);
    return next ?? steps[steps.length - 1];
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i] < currentPct) return steps[i];
  }
  return steps[0];
}

/** PDF の --total-scale-factor と表示用パーセンテージを求める */
export function pdfScaleOf(
  zoom: PdfZoom,
  clientWidth: number,
  padX: number,
  pageWidth: number,
): { scale: number; pct: number } {
  if (zoom === "fit") {
    const avail = Math.max(1, clientWidth - padX);
    const scale = clamp(avail / pageWidth, PDF_MIN_SCALE, PDF_FIT_MAX_SCALE);
    return { scale, pct: Math.round((scale / PDF_BASE_SCALE) * 100) };
  }
  const scale = clamp((zoom / 100) * PDF_BASE_SCALE, PDF_MIN_SCALE, PDF_MAX_SCALE);
  return { scale, pct: zoom };
}

export interface FloatAnchor {
  /** 選択範囲の上端・下端（スクロールコンテナのコンテンツ座標） */
  top: number;
  bottom: number;
  /** ボタン左端の希望位置（コンテンツ座標） */
  left: number;
}

export interface ScrollViewport {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
}

/**
 * 選択時の「+ ノート」ボタンがスクロール表示領域の外にはみ出さないよう位置を調整する。
 * 下に置くと見切れる場合は選択範囲の上に折り返す。
 */
export function clampFloatPos(
  anchor: FloatAnchor,
  vp: ScrollViewport,
  btn: { width: number; height: number } = { width: 156, height: 28 },
  gap = 6,
  margin = 8,
): { top: number; left: number } {
  const minLeft = vp.scrollLeft + margin;
  const maxLeft = Math.max(minLeft, vp.scrollLeft + vp.clientWidth - btn.width - margin);
  const left = clamp(anchor.left, minLeft, maxLeft);

  const minTop = vp.scrollTop + margin;
  const maxTop = Math.max(minTop, vp.scrollTop + vp.clientHeight - btn.height - margin);
  const below = anchor.bottom + gap;
  if (below <= maxTop) {
    return { top: Math.max(minTop, below), left };
  }
  const above = anchor.top - btn.height - gap;
  if (above >= minTop) {
    return { top: Math.min(maxTop, above), left };
  }
  return { top: maxTop, left };
}
