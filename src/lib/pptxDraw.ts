/**
 * PowerPoint 固有の見た目（コネクタ折れ点・文字書式・レベル継承）を表示用の値にする。
 * DrawingML 共通のテーマ・色・塗り・線・図形は drawingml.ts、XML ヘルパーは ooxml.ts に集約している。
 */

import { colorOf, type Theme } from "./drawingml";
import { kid, n3, num } from "./ooxml";

// ---------- 線（コネクタ） ----------

export interface Box {
  /** スライド上の位置と大きさ（pt） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 回転（度、時計回り） */
  rot: number;
  flipH: boolean;
  flipV: boolean;
}

/**
 * 線・コネクタの折れ点（スライド上の pt）。直線は始点と終点、カギ線（bentConnector）は角を通る。
 * 反転（flipH・flipV）で始点と終点が入れ替わり、回転は図形の中心を軸に回す
 */
export function connectorPoints(prst: string | null | undefined, box: Box, adj: number | null): [number, number][] {
  const k = (adj ?? 50000) / 100000;
  let local: [number, number][];
  if (prst === "bentConnector2") local = [[0, 0], [1, 0], [1, 1]];
  else if (prst === "bentConnector3") local = [[0, 0], [k, 0], [k, 1], [1, 1]];
  else local = [[0, 0], [1, 1]];
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const rad = (box.rot * Math.PI) / 180;
  return local.map(([u, v]) => {
    const x = box.x + (box.flipH ? 1 - u : u) * box.w;
    const y = box.y + (box.flipV ? 1 - v : v) * box.h;
    if (!rad) return [x, y];
    const dx = x - cx;
    const dy = y - cy;
    return [cx + dx * Math.cos(rad) - dy * Math.sin(rad), cy + dx * Math.sin(rad) + dy * Math.cos(rad)];
  });
}

// ---------- 文字の書式 ----------

export interface TextStyle {
  /** 文字の大きさ（pt） */
  sz?: number;
  color?: string;
  b?: boolean;
  i?: boolean;
  /** 段落の揃え（l・ctr・r・just） */
  algn?: string;
}

/** 文字の書式（a:rPr・a:defRPr）に書いてあるものだけを取り出す */
export function runStyleOf(rPr: Element | undefined, theme: Theme): TextStyle {
  const out: TextStyle = {};
  if (!rPr) return out;
  const sz = num(rPr, "sz");
  if (sz) out.sz = sz / 100;
  const b = rPr.getAttribute("b");
  if (b !== null) out.b = b === "1" || b === "true";
  const i = rPr.getAttribute("i");
  if (i !== null) out.i = i === "1" || i === "true";
  const c = colorOf(kid(rPr, "solidFill"), theme);
  if (c) out.color = c;
  return out;
}

/**
 * 段落のレベルごとの書式を、優先順に並べたリスト（図形の lstStyle → レイアウト・マスターの同じプレースホルダー →
 * マスターの txStyles → presentation.xml の defaultTextStyle）から求める。
 * リストの要素は、a:lvl1pPr〜a:lvl9pPr を子に持つ要素か、決まった書式
 */
export type StyleSource = Element | TextStyle | undefined;

export function levelStyle(sources: StyleSource[], lvl: number, theme: Theme): TextStyle {
  const out: TextStyle = {};
  const fill = (s: TextStyle) => {
    for (const k of ["sz", "color", "b", "i", "algn"] as const) if (out[k] === undefined && s[k] !== undefined) (out as Record<string, unknown>)[k] = s[k];
  };
  for (const src of sources) {
    if (!src) continue;
    if (!(src instanceof Element)) {
      fill(src);
      continue;
    }
    const p = kid(src, `lvl${lvl + 1}pPr`);
    if (!p) continue;
    fill(runStyleOf(kid(p, "defRPr"), theme));
    const algn = p.getAttribute("algn");
    if (algn && out.algn === undefined) out.algn = algn;
  }
  return out;
}

/** 書式を CSS 変数にする（表示側の .pptx-layout で使う） */
export function styleVars(s: TextStyle, scale = 1): string {
  let v = "";
  if (s.sz !== undefined) v += `--fs:${n3(s.sz * scale)};`;
  if (s.color) v += `--c:${s.color};`;
  if (s.b !== undefined) v += `--fw:${s.b ? 700 : 400};`;
  if (s.i !== undefined) v += `--fst:${s.i ? "italic" : "normal"};`;
  return v;
}
