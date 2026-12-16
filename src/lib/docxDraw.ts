/**
 * Word (.docx) の見た目（テーマ・スタイル継承・文字/段落書式・表・箇条書き・ページ余白）を
 * 表示用の CSS 変数・属性に変換する純粋関数群。
 *
 * 単位:
 * - 長さ（余白・インデント・幅・行間）: twips (dxa)。1pt = 20 twips
 * - 文字の大きさ（w:sz）: 半ポイント。1pt = 2 half-points
 * - 罫線の太さ（w:sz）: 1/8 pt。1pt = 8
 * - 画像・図形（DrawingML）: EMU。1pt = 12700 EMU（pptxDraw.ts と共通）
 */

import { EMPTY_THEME, EMU_PER_PT, kid, kids, n3, parseTheme, path, type Theme } from "./pptxDraw";

export { EMU_PER_PT, kid, kids, n3, path };

export const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const TWIPS_PER_PT = 20;

// ---------- XML ヘルパー ----------

export function wAttr(el: Element | undefined | null, name: string): string | null {
  if (!el) return null;
  return el.getAttributeNS(W_NS, name) ?? el.getAttribute(`w:${name}`) ?? el.getAttribute(name);
}

export function wVal(el: Element | undefined | null): string | null {
  return wAttr(el, "val");
}

/** Word の真偽要素（<w:b/> は true、val="0"/"false"/"off" は false、要素なしは undefined） */
export function wBool(el: Element | undefined | null): boolean | undefined {
  if (!el) return undefined;
  const v = wVal(el);
  if (v === null || v === "") return true;
  if (v === "0" || v === "false" || v === "off" || v === "none") return false;
  return true;
}

export function wNum(el: Element | undefined | null, attr = "val"): number | null {
  const v = wAttr(el, attr);
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function twips(el: Element | undefined | null, attr = "val"): number | undefined {
  const n = wNum(el, attr);
  return n === null ? undefined : n / TWIPS_PER_PT;
}

// ---------- テーマ（色・フォント） ----------

export interface WordTheme {
  theme: Theme;
  fonts: {
    majorLatin?: string;
    majorEa?: string;
    minorLatin?: string;
    minorEa?: string;
  };
}

export const EMPTY_WORD_THEME: WordTheme = {
  theme: EMPTY_THEME,
  fonts: {},
};

const WORD_THEME_COLOR_MAP: Record<string, string> = {
  dark1: "dk1",
  light1: "lt1",
  dark2: "dk2",
  light2: "lt2",
  background1: "lt1",
  text1: "dk1",
  background2: "lt2",
  text2: "dk2",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
};

function readFontGroup(group: Element | undefined): { latin?: string; ea?: string } {
  if (!group) return {};
  const latin = kid(group, "latin")?.getAttribute("typeface") || undefined;
  let ea = kid(group, "ea")?.getAttribute("typeface") || undefined;
  if (!ea) {
    const jpan = kids(group, "font").find((f) => f.getAttribute("script") === "Jpan");
    ea = jpan?.getAttribute("typeface") || undefined;
  }
  return { latin, ea };
}

export function parseWordTheme(themeEl: Element | null): WordTheme {
  const theme = parseTheme(themeEl, undefined);
  const fontScheme = themeEl ? Array.from(themeEl.getElementsByTagNameNS("*", "fontScheme"))[0] : undefined;
  const major = readFontGroup(kid(fontScheme, "majorFont"));
  const minor = readFontGroup(kid(fontScheme, "minorFont"));
  return {
    theme,
    fonts: {
      majorLatin: major.latin,
      majorEa: major.ea,
      minorLatin: minor.latin,
      minorEa: minor.ea,
    },
  };
}

// ---------- 色・網掛け・蛍光ペン ----------

const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: "#ffff00",
  green: "#00ff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  blue: "#0000ff",
  red: "#ff0000",
  darkBlue: "#000080",
  darkCyan: "#008080",
  darkGreen: "#008000",
  darkMagenta: "#800080",
  darkRed: "#800000",
  darkYellow: "#808000",
  darkGray: "#808080",
  lightGray: "#c0c0c0",
  black: "#000000",
  white: "#ffffff",
};

function hexToRgb(hex: string): [number, number, number] | null {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** テーマ色＋tint/shade（16 進 00〜FF）から CSS カラーを計算する */
export function resolveThemeColor(name: string | null, tintHex: string | null, shadeHex: string | null, wt: WordTheme): string | null {
  if (!name) return null;
  const key = WORD_THEME_COLOR_MAP[name] ?? name;
  const baseHex = wt.theme.colors[wt.theme.map[key] ?? key];
  if (!baseHex) return null;
  const rgb = hexToRgb(baseHex);
  if (!rgb) return null;
  let [r, g, b] = rgb;
  if (tintHex && /^[0-9a-f]{2}$/i.test(tintHex)) {
    const t = parseInt(tintHex, 16) / 255;
    r = r * t + 255 * (1 - t);
    g = g * t + 255 * (1 - t);
    b = b * t + 255 * (1 - t);
  }
  if (shadeHex && /^[0-9a-f]{2}$/i.test(shadeHex)) {
    const s = parseInt(shadeHex, 16) / 255;
    r = r * s;
    g = g * s;
    b = b * s;
  }
  return rgbToHex(r, g, b);
}

/** w:color などの色属性を解決する。val="auto"/"none" は null */
export function resolveWordColor(
  val: string | null,
  themeColor: string | null,
  themeTint: string | null,
  themeShade: string | null,
  wt: WordTheme,
): string | null {
  if (val && /^[0-9a-f]{6}$/i.test(val)) return `#${val.toLowerCase()}`;
  if (val === "none") return null;
  if (themeColor) return resolveThemeColor(themeColor, themeTint, themeShade, wt);
  return null;
}

/** w:shd の背景色（val="nil" / fill="auto" は未指定扱い） */
export function resolveShading(shd: Element | undefined, wt: WordTheme): string | null {
  if (!shd) return null;
  const pat = wVal(shd);
  if (pat === "nil") return null;
  const fill = resolveWordColor(wAttr(shd, "fill"), wAttr(shd, "themeFill"), wAttr(shd, "themeFillTint"), wAttr(shd, "themeFillShade"), wt);
  if (fill) {
    // 網掛けパターン（pct10 など）＋前景色が指定されている場合は簡易ブレンド
    const m = pat ? /^pct(\d+)$/.exec(pat) : null;
    if (m) {
      const fg = resolveWordColor(wAttr(shd, "color"), wAttr(shd, "themeColor"), wAttr(shd, "themeTint"), wAttr(shd, "themeShade"), wt);
      const a = Number(m[1]) / 100;
      const fr = fg ? hexToRgb(fg.slice(1)) : null;
      const br = hexToRgb(fill.slice(1));
      if (fr && br) return rgbToHex(fr[0] * a + br[0] * (1 - a), fr[1] * a + br[1] * (1 - a), fr[2] * a + br[2] * (1 - a));
    }
    return fill;
  }
  const m = pat ? /^pct(\d+)$/.exec(pat) : null;
  if (m) {
    const fg = resolveWordColor(wAttr(shd, "color"), wAttr(shd, "themeColor"), wAttr(shd, "themeTint"), wAttr(shd, "themeShade"), wt);
    const a = Number(m[1]) / 100;
    const fr = (fg ? hexToRgb(fg.slice(1)) : null) ?? [0, 0, 0];
    return rgbToHex(fr[0] * a + 255 * (1 - a), fr[1] * a + 255 * (1 - a), fr[2] * a + 255 * (1 - a));
  }
  return null;
}

// ---------- 罫線 ----------

export interface BorderSpec {
  style: "none" | "solid" | "double" | "dotted" | "dashed" | "ridge" | "groove";
  /** 太さ（pt） */
  width: number;
  color: string;
}

const BORDER_STYLE_MAP: Record<string, BorderSpec["style"]> = {
  none: "none",
  nil: "none",
  single: "solid",
  thick: "solid",
  double: "double",
  triple: "double",
  dotted: "dotted",
  dashed: "dashed",
  dashSmallGap: "dashed",
  dotDash: "dashed",
  dotDotDash: "dashed",
  dashDotStroked: "dashed",
  wave: "solid",
  doubleWave: "double",
  inset: "groove",
  outset: "ridge",
  threeDEmboss: "ridge",
  threeDEngrave: "groove",
};

export function parseBorder(el: Element | undefined, wt: WordTheme): BorderSpec | undefined {
  if (!el) return undefined;
  const val = wVal(el);
  if (!val) return undefined;
  const style = BORDER_STYLE_MAP[val] ?? "solid";
  if (style === "none") return { style: "none", width: 0, color: "transparent" };
  const sz = wNum(el, "sz");
  const width = sz === null ? 0.5 : Math.max(0.5, sz / 8);
  const color =
    resolveWordColor(wAttr(el, "color"), wAttr(el, "themeColor"), wAttr(el, "themeTint"), wAttr(el, "themeShade"), wt) ?? "var(--w-auto-bdr, #000)";
  return { style, width, color };
}

export function borderCss(b: BorderSpec | undefined): string | undefined {
  if (!b) return undefined;
  if (b.style === "none") return "none";
  const minPx = b.style === "double" ? "3px" : "1px";
  return `max(${minPx}, calc(${n3(b.width)} * var(--pt))) ${b.style} ${b.color}`;
}

export interface Borders {
  top?: BorderSpec;
  bottom?: BorderSpec;
  left?: BorderSpec;
  right?: BorderSpec;
  insideH?: BorderSpec;
  insideV?: BorderSpec;
}

export function parseBorders(holder: Element | undefined, wt: WordTheme): Borders | undefined {
  if (!holder) return undefined;
  const out: Borders = {};
  let any = false;
  const set = (k: keyof Borders, el: Element | undefined) => {
    const b = parseBorder(el, wt);
    if (b) {
      out[k] = b;
      any = true;
    }
  };
  set("top", kid(holder, "top"));
  set("bottom", kid(holder, "bottom"));
  set("left", kid(holder, "left") ?? kid(holder, "start"));
  set("right", kid(holder, "right") ?? kid(holder, "end"));
  set("insideH", kid(holder, "insideH"));
  set("insideV", kid(holder, "insideV"));
  return any ? out : undefined;
}

export function mergeBorders(base: Borders | undefined, over: Borders | undefined): Borders | undefined {
  if (!base) return over;
  if (!over) return base;
  return {
    top: over.top ?? base.top,
    bottom: over.bottom ?? base.bottom,
    left: over.left ?? base.left,
    right: over.right ?? base.right,
    insideH: over.insideH ?? base.insideH,
    insideV: over.insideV ?? base.insideV,
  };
}

// ---------- フォント ----------

function cleanFontName(name: string | null | undefined): string | undefined {
  if (!name) return undefined;
  const s = name.replace(/["'\\;{}()<>]/g, "").trim();
  return s || undefined;
}

function themeFontName(ref: string | null, wt: WordTheme): string | undefined {
  if (!ref) return undefined;
  if (ref === "majorEastAsia") return wt.fonts.majorEa;
  if (ref === "minorEastAsia") return wt.fonts.minorEa;
  if (ref === "majorHAnsi" || ref === "majorAscii") return wt.fonts.majorLatin;
  if (ref === "minorHAnsi" || ref === "minorAscii") return wt.fonts.minorLatin;
  return undefined;
}

export function parseFontFamily(rFonts: Element | undefined, wt: WordTheme): string | undefined {
  if (!rFonts) return undefined;
  const latin = cleanFontName(wAttr(rFonts, "ascii") ?? wAttr(rFonts, "hAnsi") ?? themeFontName(wAttr(rFonts, "asciiTheme") ?? wAttr(rFonts, "hAnsiTheme"), wt));
  const ea = cleanFontName(wAttr(rFonts, "eastAsia") ?? themeFontName(wAttr(rFonts, "eastAsiaTheme"), wt));
  const list: string[] = [];
  if (latin) list.push(`"${latin}"`);
  if (ea && ea !== latin) list.push(`"${ea}"`);
  if (list.length === 0) return undefined;
  const isSerif = /明朝|mincho|serif|times|georgia|cambria/i.test(`${ea ?? ""} ${latin ?? ""}`);
  list.push(isSerif ? '"Yu Mincho", "Hiragino Mincho ProN", serif' : '"Yu Gothic UI", "Yu Gothic", "Meiryo", sans-serif');
  return list.join(", ");
}

// ---------- 文字書式（rPr）・段落書式（pPr） ----------

export interface RunStyle {
  font?: string;
  /** 文字の大きさ（pt） */
  size?: number;
  color?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: string;
  underlineColor?: string;
  strike?: boolean;
  vertAlign?: "superscript" | "subscript" | "baseline";
  caps?: "all" | "small" | "none";
  charSpacing?: number;
  rStyle?: string;
}

export interface ParaStyle {
  align?: "left" | "center" | "right" | "justify";
  /** 左インデント（pt） */
  indentLeft?: number;
  /** 右インデント（pt） */
  indentRight?: number;
  /** 1 行目インデント（pt。ぶら下げは負の値） */
  firstLine?: number;
  /** 段落前（pt） */
  spaceBefore?: number;
  /** 段落後（pt） */
  spaceAfter?: number;
  /** 行間（mode="auto" は倍率、"exact"/"atLeast" は pt） */
  lineHeight?: number;
  lineHeightMode?: "auto" | "exact" | "atLeast";
  bg?: string;
  borders?: Borders;
  pageBreakBefore?: boolean;
  numId?: string;
  ilvl?: number;
  outlineLvl?: number;
  pStyle?: string;
  /** 段落スタイル由来の既定の文字書式 */
  run?: RunStyle;
}

export function parseRunProps(rPr: Element | undefined, wt: WordTheme): RunStyle {
  if (!rPr) return {};
  const out: RunStyle = {};
  const rStyle = wVal(kid(rPr, "rStyle"));
  if (rStyle) out.rStyle = rStyle;
  const font = parseFontFamily(kid(rPr, "rFonts"), wt);
  if (font) out.font = font;
  const sz = wNum(kid(rPr, "sz")) ?? wNum(kid(rPr, "szCs"));
  if (sz !== null && sz > 0) out.size = sz / 2;
  const colorEl = kid(rPr, "color");
  if (colorEl) {
    const c = resolveWordColor(wVal(colorEl), wAttr(colorEl, "themeColor"), wAttr(colorEl, "themeTint"), wAttr(colorEl, "themeShade"), wt);
    if (c) out.color = c;
  }
  const hl = wVal(kid(rPr, "highlight"));
  if (hl && hl !== "none" && HIGHLIGHT_COLORS[hl]) out.bg = HIGHLIGHT_COLORS[hl];
  else {
    const shd = resolveShading(kid(rPr, "shd"), wt);
    if (shd) out.bg = shd;
  }
  const b = wBool(kid(rPr, "b"));
  if (b !== undefined) out.bold = b;
  const it = wBool(kid(rPr, "i"));
  if (it !== undefined) out.italic = it;
  const uEl = kid(rPr, "u");
  if (uEl) {
    const uv = wVal(uEl) ?? "single";
    out.underline = uv;
    const uc = resolveWordColor(wAttr(uEl, "color"), wAttr(uEl, "themeColor"), wAttr(uEl, "themeTint"), wAttr(uEl, "themeShade"), wt);
    if (uc) out.underlineColor = uc;
  }
  const strike = wBool(kid(rPr, "strike")) ?? wBool(kid(rPr, "dstrike"));
  if (strike !== undefined) out.strike = strike;
  const va = wVal(kid(rPr, "vertAlign"));
  if (va === "superscript" || va === "subscript" || va === "baseline") out.vertAlign = va;
  const caps = wBool(kid(rPr, "caps"));
  const smallCaps = wBool(kid(rPr, "smallCaps"));
  if (caps) out.caps = "all";
  else if (smallCaps) out.caps = "small";
  else if (caps === false || smallCaps === false) out.caps = "none";
  const sp = twips(kid(rPr, "spacing"));
  if (sp !== undefined) out.charSpacing = sp;
  return out;
}

export function mergeRunStyle(base: RunStyle | undefined, over: RunStyle | undefined): RunStyle {
  if (!base) return over ? { ...over } : {};
  if (!over) return { ...base };
  return {
    font: over.font ?? base.font,
    size: over.size ?? base.size,
    color: over.color ?? base.color,
    bg: over.bg ?? base.bg,
    bold: over.bold ?? base.bold,
    italic: over.italic ?? base.italic,
    underline: over.underline ?? base.underline,
    underlineColor: over.underlineColor ?? base.underlineColor,
    strike: over.strike ?? base.strike,
    vertAlign: over.vertAlign ?? base.vertAlign,
    caps: over.caps ?? base.caps,
    charSpacing: over.charSpacing ?? base.charSpacing,
    rStyle: over.rStyle ?? base.rStyle,
  };
}

export function parseParaProps(pPr: Element | undefined, wt: WordTheme): ParaStyle {
  if (!pPr) return {};
  const out: ParaStyle = {};
  const pStyle = wVal(kid(pPr, "pStyle"));
  if (pStyle) out.pStyle = pStyle;
  const jc = wVal(kid(pPr, "jc"));
  if (jc === "left" || jc === "start") out.align = "left";
  else if (jc === "center") out.align = "center";
  else if (jc === "right" || jc === "end") out.align = "right";
  else if (jc === "both" || jc === "distribute") out.align = "justify";

  const ind = kid(pPr, "ind");
  if (ind) {
    const charsToPt = (attr: string) => {
      const c = wNum(ind, attr);
      return c === null ? undefined : (c / 100) * 10.5;
    };
    const l = twips(ind, "left") ?? twips(ind, "start") ?? charsToPt("leftChars") ?? charsToPt("startChars");
    const r = twips(ind, "right") ?? twips(ind, "end") ?? charsToPt("rightChars") ?? charsToPt("endChars");
    const fl = twips(ind, "firstLine") ?? charsToPt("firstLineChars");
    const hg = twips(ind, "hanging") ?? charsToPt("hangingChars");
    if (l !== undefined) out.indentLeft = l;
    if (r !== undefined) out.indentRight = r;
    if (hg !== undefined) out.firstLine = -hg;
    else if (fl !== undefined) out.firstLine = fl;
  }

  const spacing = kid(pPr, "spacing");
  if (spacing) {
    const linesToPt = (attr: string) => {
      const n = wNum(spacing, attr);
      return n === null ? undefined : (n / 100) * 12;
    };
    const before = twips(spacing, "before") ?? linesToPt("beforeLines");
    const after = twips(spacing, "after") ?? linesToPt("afterLines");
    if (before !== undefined) out.spaceBefore = before;
    else if (wAttr(spacing, "beforeAutospacing") === "1") out.spaceBefore = 5;
    if (after !== undefined) out.spaceAfter = after;
    else if (wAttr(spacing, "afterAutospacing") === "1") out.spaceAfter = 5;
    const line = wNum(spacing, "line");
    const rule = wAttr(spacing, "lineRule") ?? "auto";
    if (line !== null && line > 0) {
      if (rule === "exact" || rule === "atLeast") {
        out.lineHeight = line / TWIPS_PER_PT;
        out.lineHeightMode = rule;
      } else {
        out.lineHeight = line / 240;
        out.lineHeightMode = "auto";
      }
    }
  }

  const shd = resolveShading(kid(pPr, "shd"), wt);
  if (shd) out.bg = shd;
  const borders = parseBorders(kid(pPr, "pBdr"), wt);
  if (borders) out.borders = borders;
  if (wBool(kid(pPr, "pageBreakBefore"))) out.pageBreakBefore = true;

  const numPr = kid(pPr, "numPr");
  if (numPr) {
    const numId = wVal(kid(numPr, "numId"));
    const ilvl = wNum(kid(numPr, "ilvl"));
    if (numId !== null) out.numId = numId;
    if (ilvl !== null) out.ilvl = ilvl;
  }

  const outline = wNum(kid(pPr, "outlineLvl"));
  if (outline !== null) out.outlineLvl = outline;

  const rPr = kid(pPr, "rPr");
  if (rPr) out.run = parseRunProps(rPr, wt);

  return out;
}

export function mergeParaStyle(base: ParaStyle | undefined, over: ParaStyle | undefined): ParaStyle {
  if (!base) return over ? { ...over, run: over.run ? { ...over.run } : undefined } : {};
  if (!over) return { ...base, run: base.run ? { ...base.run } : undefined };
  return {
    align: over.align ?? base.align,
    indentLeft: over.indentLeft ?? base.indentLeft,
    indentRight: over.indentRight ?? base.indentRight,
    firstLine: over.firstLine ?? base.firstLine,
    spaceBefore: over.spaceBefore ?? base.spaceBefore,
    spaceAfter: over.spaceAfter ?? base.spaceAfter,
    lineHeight: over.lineHeight ?? base.lineHeight,
    lineHeightMode: over.lineHeight !== undefined ? over.lineHeightMode : base.lineHeightMode,
    bg: over.bg ?? base.bg,
    borders: mergeBorders(base.borders, over.borders),
    pageBreakBefore: over.pageBreakBefore ?? base.pageBreakBefore,
    numId: over.numId ?? base.numId,
    ilvl: over.ilvl ?? base.ilvl,
    outlineLvl: over.outlineLvl ?? base.outlineLvl,
    pStyle: over.pStyle ?? base.pStyle,
    run: mergeRunStyle(base.run, over.run),
  };
}

// ---------- 表の書式（tblPr・tcPr・tblStylePr） ----------

export interface CellMargins {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface TableStyle {
  borders?: Borders;
  cellMargins?: CellMargins;
  cellBg?: string;
  /** 表スタイル全体にかかる既定の段落・文字書式 */
  para?: ParaStyle;
  run?: RunStyle;
  /** 条件付き書式（firstRow / band1Horz など） */
  conditionals?: Record<string, { borders?: Borders; cellBg?: string; run?: RunStyle; para?: ParaStyle }>;
}

export function parseCellMargins(holder: Element | undefined): CellMargins | undefined {
  if (!holder) return undefined;
  const read = (el: Element | undefined) => {
    if (!el) return undefined;
    const type = wAttr(el, "type") ?? "dxa";
    if (type === "nil") return 0;
    if (type !== "dxa") return undefined;
    return twips(el, "w");
  };
  const out: CellMargins = {
    top: read(kid(holder, "top")),
    right: read(kid(holder, "right") ?? kid(holder, "end")),
    bottom: read(kid(holder, "bottom")),
    left: read(kid(holder, "left") ?? kid(holder, "start")),
  };
  return out.top !== undefined || out.right !== undefined || out.bottom !== undefined || out.left !== undefined ? out : undefined;
}

export function mergeCellMargins(base: CellMargins | undefined, over: CellMargins | undefined): CellMargins | undefined {
  if (!base) return over;
  if (!over) return base;
  return {
    top: over.top ?? base.top,
    right: over.right ?? base.right,
    bottom: over.bottom ?? base.bottom,
    left: over.left ?? base.left,
  };
}

/** w:tblW / w:tcW を CSS 幅文字列（% または pt 計算式）にする */
export function parseTableWidth(el: Element | undefined): string | undefined {
  if (!el) return undefined;
  const type = wAttr(el, "type") ?? "dxa";
  const w = wNum(el, "w");
  if (w === null || w <= 0 || type === "auto" || type === "nil") return undefined;
  if (type === "pct") return `${n3(w / 50)}%`;
  if (type === "dxa") return `calc(${n3(w / TWIPS_PER_PT)} * var(--pt))`;
  return undefined;
}

// ---------- styles.xml の解析と継承解決 ----------

interface RawStyle {
  id: string;
  type: string;
  name: string;
  basedOn: string | null;
  isDefault: boolean;
  pPr?: ParaStyle;
  rPr?: RunStyle;
  tblBorders?: Borders;
  tblCellMar?: CellMargins;
  tcBg?: string;
  conditionals?: TableStyle["conditionals"];
}

export class WordStyles {
  readonly docDefaultRun: RunStyle;
  readonly docDefaultPara: ParaStyle;
  readonly defaultParaId: string | null = null;
  readonly defaultTableId: string | null = null;
  private readonly raw = new Map<string, RawStyle>();
  private readonly paraCache = new Map<string, ParaStyle>();
  private readonly charCache = new Map<string, RunStyle>();
  private readonly tableCache = new Map<string, TableStyle>();

  constructor(stylesEl: Element | null, wt: WordTheme) {
    const defaults = kid(stylesEl, "docDefaults");
    this.docDefaultRun = parseRunProps(path(defaults, "rPrDefault", "rPr"), wt);
    this.docDefaultPara = parseParaProps(path(defaults, "pPrDefault", "pPr"), wt);

    for (const s of kids(stylesEl, "style")) {
      const id = wAttr(s, "styleId");
      const type = wAttr(s, "type");
      if (!id || !type) continue;
      const name = wVal(kid(s, "name")) ?? id;
      const basedOn = wVal(kid(s, "basedOn"));
      const isDefault = wAttr(s, "default") === "1" || wAttr(s, "default") === "true";
      const tblPr = kid(s, "tblPr");
      const tcPr = kid(s, "tcPr");

      let conditionals: TableStyle["conditionals"];
      for (const c of kids(s, "tblStylePr")) {
        const ct = wAttr(c, "type");
        if (!ct) continue;
        const cTcPr = kid(c, "tcPr");
        const entry = {
          borders: mergeBorders(parseBorders(path(c, "tblPr", "tblBorders"), wt), parseBorders(kid(cTcPr, "tcBorders"), wt)),
          cellBg: resolveShading(kid(cTcPr, "shd"), wt) ?? undefined,
          run: kid(c, "rPr") ? parseRunProps(kid(c, "rPr"), wt) : undefined,
          para: kid(c, "pPr") ? parseParaProps(kid(c, "pPr"), wt) : undefined,
        };
        (conditionals ??= {})[ct] = entry;
      }

      this.raw.set(id, {
        id,
        type,
        name,
        basedOn,
        isDefault,
        pPr: kid(s, "pPr") ? parseParaProps(kid(s, "pPr"), wt) : undefined,
        rPr: kid(s, "rPr") ? parseRunProps(kid(s, "rPr"), wt) : undefined,
        tblBorders: parseBorders(kid(tblPr, "tblBorders"), wt),
        tblCellMar: parseCellMargins(kid(tblPr, "tblCellMar")),
        tcBg: resolveShading(kid(tcPr, "shd"), wt) ?? undefined,
        conditionals,
      });
      if (isDefault && type === "paragraph") this.defaultParaId = id;
      if (isDefault && type === "table") this.defaultTableId = id;
    }
  }

  nameOf(id: string | undefined): string | undefined {
    return id ? this.raw.get(id)?.name : undefined;
  }

  /** スタイル名・アウトラインレベル一覧（detectHeadingStyles と同じ判定） */
  detectHeadingStyles(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, st] of this.raw) {
      if (st.type !== "paragraph") continue;
      if (/^heading [1-9]$/i.test(st.name)) continue;
      const resolved = this.paraStyle(id);
      const lvl = resolved.outlineLvl;
      if (lvl !== undefined && Number.isInteger(lvl) && lvl >= 0 && lvl <= 8) {
        out[st.name] = Math.min(lvl + 1, 6);
      }
    }
    return out;
  }

  /** 段落スタイル（basedOn をさかのぼって docDefaults まで合成） */
  paraStyle(id: string | undefined): ParaStyle {
    const key = id ?? this.defaultParaId ?? "";
    const cached = this.paraCache.get(key);
    if (cached) return cached;

    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur: string | null = id ?? this.defaultParaId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const st = this.raw.get(cur);
      if (!st || st.type !== "paragraph") break;
      chain.push(st);
      cur = st.basedOn;
    }
    chain.reverse();

    let acc: ParaStyle = { ...this.docDefaultPara, run: { ...this.docDefaultRun } };
    for (const st of chain) {
      acc = mergeParaStyle(acc, st.pPr);
      if (st.rPr) acc.run = mergeRunStyle(acc.run, st.rPr);
    }
    this.paraCache.set(key, acc);
    return acc;
  }

  /** 文字スタイル（basedOn をさかのぼって合成。docDefaults は含めない） */
  charStyle(id: string | undefined): RunStyle {
    if (!id) return {};
    const cached = this.charCache.get(id);
    if (cached) return cached;

    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur: string | null = id;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const st = this.raw.get(cur);
      if (!st || st.type !== "character") break;
      chain.push(st);
      cur = st.basedOn;
    }
    chain.reverse();

    let acc: RunStyle = {};
    for (const st of chain) acc = mergeRunStyle(acc, st.rPr);
    this.charCache.set(id, acc);
    return acc;
  }

  /** 表スタイル（basedOn をさかのぼって合成） */
  tableStyle(id: string | undefined): TableStyle {
    const key = id ?? this.defaultTableId ?? "";
    const cached = this.tableCache.get(key);
    if (cached) return cached;

    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur: string | null = id ?? this.defaultTableId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const st = this.raw.get(cur);
      if (!st || st.type !== "table") break;
      chain.push(st);
      cur = st.basedOn;
    }
    chain.reverse();

    const acc: TableStyle = {};
    for (const st of chain) {
      acc.borders = mergeBorders(acc.borders, st.tblBorders);
      acc.cellMargins = mergeCellMargins(acc.cellMargins, st.tblCellMar);
      if (st.tcBg) acc.cellBg = st.tcBg;
      if (st.pPr) acc.para = mergeParaStyle(acc.para, st.pPr);
      if (st.rPr) acc.run = mergeRunStyle(acc.run, st.rPr);
      if (st.conditionals) {
        acc.conditionals ??= {};
        for (const [k, v] of Object.entries(st.conditionals)) {
          const prev = acc.conditionals[k];
          acc.conditionals[k] = {
            borders: mergeBorders(prev?.borders, v.borders),
            cellBg: v.cellBg ?? prev?.cellBg,
            run: mergeRunStyle(prev?.run, v.run),
            para: mergeParaStyle(prev?.para, v.para),
          };
        }
      }
    }
    this.tableCache.set(key, acc);
    return acc;
  }

  /** numbering スタイルリンク（w:numStyleLink）用の numId 解決 */
  numberingLink(styleId: string): string | undefined {
    const st = this.raw.get(styleId);
    return st?.pPr?.numId;
  }
}

// ---------- 箇条書き（numbering.xml） ----------

interface NumLevel {
  start: number;
  numFmt: string;
  lvlText: string;
  lvlRestart: number | null;
  indentLeft?: number;
  firstLine?: number;
}

interface NumDef {
  levels: Map<number, NumLevel>;
}

const BULLET_GLYPHS: Record<string, string> = {
  "\uf0b7": "•",
  "\uf0a7": "▪",
  "\uf076": "❖",
  "\uf0d8": "➢",
  "\uf0fc": "✓",
  "\uf0a8": "◇",
  "\uf071": "□",
  "\uf06e": "■",
  o: "◦",
};

function toRoman(n: number, upper: boolean): string {
  if (n <= 0 || n >= 4000) return String(n);
  const tbl: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let rem = n;
  let out = "";
  for (const [v, s] of tbl) {
    while (rem >= v) {
      out += s;
      rem -= v;
    }
  }
  return upper ? out : out.toLowerCase();
}

function toAlpha(n: number, upper: boolean): string {
  if (n <= 0) return String(n);
  const base = upper ? 65 : 97;
  const idx = (n - 1) % 26;
  const rep = Math.floor((n - 1) / 26) + 1;
  return String.fromCharCode(base + idx).repeat(rep);
}

const KANJI_DIGITS = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function toJapaneseCounting(n: number): string {
  if (n <= 0 || n >= 100) return String(n);
  if (n < 10) return KANJI_DIGITS[n];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return (tens > 1 ? KANJI_DIGITS[tens] : "") + "十" + (ones > 0 ? KANJI_DIGITS[ones] : "");
}

const AIUEO = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン";
const IROHA = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス";
const KANSHI = "甲乙丙丁戊己庚辛壬癸";

export function formatCounter(n: number, fmt: string): string {
  switch (fmt) {
    case "decimal":
      return String(n);
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "upperRoman":
      return toRoman(n, true);
    case "lowerRoman":
      return toRoman(n, false);
    case "upperLetter":
      return toAlpha(n, true);
    case "lowerLetter":
      return toAlpha(n, false);
    case "decimalEnclosedCircle":
      return n >= 1 && n <= 20 ? String.fromCharCode(0x245f + n) : `(${n})`;
    case "japaneseCounting":
    case "japaneseLegal":
    case "ideographDigital":
      return toJapaneseCounting(n);
    case "aiueo":
    case "aiueoFullWidth":
      return AIUEO[(n - 1) % AIUEO.length] ?? String(n);
    case "iroha":
    case "irohaFullWidth":
      return IROHA[(n - 1) % IROHA.length] ?? String(n);
    case "ideographTraditional":
      return KANSHI[(n - 1) % KANSHI.length] ?? String(n);
    case "none":
      return "";
    default:
      return String(n);
  }
}

function parseLvl(lvlEl: Element): NumLevel {
  const start = wNum(kid(lvlEl, "start")) ?? 1;
  const numFmt = wVal(kid(lvlEl, "numFmt")) ?? "decimal";
  const lvlText = wVal(kid(lvlEl, "lvlText")) ?? "";
  const lvlRestart = wNum(kid(lvlEl, "lvlRestart"));
  const ind = path(lvlEl, "pPr", "ind");
  const indentLeft = ind ? (twips(ind, "left") ?? twips(ind, "start")) : undefined;
  const hg = ind ? twips(ind, "hanging") : undefined;
  const fl = ind ? twips(ind, "firstLine") : undefined;
  return { start, numFmt, lvlText, lvlRestart, indentLeft, firstLine: hg !== undefined ? -hg : fl };
}

export interface ResolvedListMarker {
  marker: string;
  ordered: boolean;
  indentLeft?: number;
  firstLine?: number;
}

export class WordNumbering {
  private readonly defs = new Map<string, NumDef>();
  private readonly counters = new Map<string, Map<number, number>>();

  constructor(numEl: Element | null, styles?: WordStyles) {
    if (!numEl) return;
    const abstracts = new Map<string, { levels: Map<number, NumLevel>; styleLink?: string }>();
    for (const a of kids(numEl, "abstractNum")) {
      const id = wAttr(a, "abstractNumId");
      if (!id) continue;
      const levels = new Map<number, NumLevel>();
      for (const l of kids(a, "lvl")) {
        const ilvl = wNum(l, "ilvl");
        if (ilvl !== null) levels.set(ilvl, parseLvl(l));
      }
      const styleLink = wVal(kid(a, "numStyleLink")) ?? undefined;
      abstracts.set(id, { levels, styleLink });
    }

    for (const n of kids(numEl, "num")) {
      const numId = wAttr(n, "numId");
      const absId = wVal(kid(n, "abstractNumId"));
      if (!numId || !absId) continue;
      const abs = abstracts.get(absId);
      if (!abs) continue;
      const levels = new Map<number, NumLevel>(abs.levels);
      for (const ov of kids(n, "lvlOverride")) {
        const ilvl = wNum(ov, "ilvl");
        if (ilvl === null) continue;
        const ovLvl = kid(ov, "lvl");
        const startOv = wNum(kid(ov, "startOverride"));
        if (ovLvl) levels.set(ilvl, parseLvl(ovLvl));
        else if (startOv !== null) {
          const prev = levels.get(ilvl);
          if (prev) levels.set(ilvl, { ...prev, start: startOv });
        }
      }
      this.defs.set(numId, { levels });
    }
    // numStyleLink は前方参照になりうるので 2 パス目で解決する
    if (styles) {
      for (const n of kids(numEl, "num")) {
        const numId = wAttr(n, "numId");
        const absId = wVal(kid(n, "abstractNumId"));
        if (!numId || !absId) continue;
        const abs = abstracts.get(absId);
        const def = this.defs.get(numId);
        if (!abs || !def || def.levels.size > 0 || !abs.styleLink) continue;
        const linkedNum = styles.numberingLink(abs.styleLink);
        const linkedDef = linkedNum ? this.defs.get(linkedNum) : undefined;
        if (linkedDef) {
          for (const [k, v] of linkedDef.levels) def.levels.set(k, v);
        }
      }
    }
  }

  has(numId: string | undefined): boolean {
    return !!numId && numId !== "0" && this.defs.has(numId);
  }

  /** 次のリスト項目の記号・番号を進めて返す */
  next(numId: string, ilvl: number): ResolvedListMarker | null {
    const def = this.defs.get(numId);
    if (!def) return null;
    const lvl = def.levels.get(ilvl) ?? def.levels.get(0);
    if (!lvl) return null;

    let state = this.counters.get(numId);
    if (!state) {
      state = new Map<number, number>();
      this.counters.set(numId, state);
    }

    const cur = state.has(ilvl) ? state.get(ilvl)! + 1 : lvl.start;
    state.set(ilvl, cur);
    // 下位レベルのカウンタをリセット
    for (const [k] of state) {
      if (k > ilvl) {
        const childLvl = def.levels.get(k);
        if (childLvl?.lvlRestart !== 0) state.delete(k);
      }
    }

    if (lvl.numFmt === "bullet") {
      const raw = lvl.lvlText || "•";
      const mapped = BULLET_GLYPHS[raw] ?? (raw.charCodeAt(0) >= 0xf000 ? "•" : raw);
      return { marker: mapped, ordered: false, indentLeft: lvl.indentLeft, firstLine: lvl.firstLine };
    }
    if (lvl.numFmt === "none") {
      return { marker: "", ordered: false, indentLeft: lvl.indentLeft, firstLine: lvl.firstLine };
    }

    const marker = (lvl.lvlText || `%${ilvl + 1}.`).replace(/%([1-9])/g, (_, d) => {
      const idx = Number(d) - 1;
      const targetLvl = def.levels.get(idx);
      const val = state!.get(idx) ?? targetLvl?.start ?? 1;
      return formatCounter(val, targetLvl?.numFmt ?? "decimal");
    });
    return { marker, ordered: true, indentLeft: lvl.indentLeft, firstLine: lvl.firstLine };
  }
}

// ---------- セクション（ページサイズ・余白・段組み） ----------

export interface SectionLayout {
  /** 用紙幅（pt） */
  width: number;
  /** 用紙高さ（pt） */
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  cols: number;
  colSpace: number;
  headerRid?: string;
  footerRid?: string;
}

/** 既定は A4（595.3pt × 841.9pt）・余白 72pt */
export const DEFAULT_SECTION: SectionLayout = {
  width: 595.3,
  height: 841.9,
  marginTop: 72,
  marginRight: 72,
  marginBottom: 72,
  marginLeft: 72,
  cols: 1,
  colSpace: 36,
};

export function parseSection(sectPr: Element | undefined): SectionLayout {
  if (!sectPr) return { ...DEFAULT_SECTION };
  const pgSz = kid(sectPr, "pgSz");
  const pgMar = kid(sectPr, "pgMar");
  const colsEl = kid(sectPr, "cols");
  const w = twips(pgSz, "w") ?? DEFAULT_SECTION.width;
  const h = twips(pgSz, "h") ?? DEFAULT_SECTION.height;

  const pickRef = (tag: string): string | undefined => {
    const refs = kids(sectPr, tag);
    const chosen = refs.find((r) => wAttr(r, "type") === "default") ?? refs.find((r) => wAttr(r, "type") === "first") ?? refs[0];
    if (!chosen) return undefined;
    return chosen.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? chosen.getAttribute("r:id") ?? undefined;
  };

  return {
    width: w > 100 ? w : DEFAULT_SECTION.width,
    height: h > 100 ? h : DEFAULT_SECTION.height,
    marginTop: twips(pgMar, "top") ?? DEFAULT_SECTION.marginTop,
    marginRight: twips(pgMar, "right") ?? DEFAULT_SECTION.marginRight,
    marginBottom: twips(pgMar, "bottom") ?? DEFAULT_SECTION.marginBottom,
    marginLeft: twips(pgMar, "left") ?? DEFAULT_SECTION.marginLeft,
    cols: Math.max(1, Math.min(4, wNum(colsEl, "num") ?? 1)),
    colSpace: twips(colsEl, "space") ?? DEFAULT_SECTION.colSpace,
    headerRid: pickRef("headerReference"),
    footerRid: pickRef("footerReference"),
  };
}

// ---------- CSS 変数の生成 ----------

/** RunStyle の CSS 変数とデータ属性を作る（書式が無ければ空） */
export function runCssVars(r: RunStyle): { style: string; attrs: string } {
  const vars: string[] = [];
  const attrs: string[] = [];
  if (r.font) vars.push(`--ff:${r.font}`);
  if (r.size !== undefined) vars.push(`--fs:${n3(r.size)}`);
  if (r.color) vars.push(`--c:${r.color}`);
  if (r.bg) vars.push(`--rbg:${r.bg}`);
  if (r.bold === true) vars.push(`--fw:700`);
  else if (r.bold === false) vars.push(`--fw:400`);
  if (r.italic === true) vars.push(`--fi:italic`);
  else if (r.italic === false) vars.push(`--fi:normal`);
  if (r.underline && r.underline !== "none") {
    const uKind =
      r.underline === "double"
        ? "double"
        : r.underline === "dotted" || r.underline === "dottedHeavy"
          ? "dotted"
          : r.underline.includes("dash") || r.underline.includes("Dash")
            ? "dashed"
            : r.underline.includes("wave") || r.underline.includes("Wave")
              ? "wavy"
              : "solid";
    attrs.push(`data-u="${uKind}"`);
    if (r.underlineColor) vars.push(`--uc:${r.underlineColor}`);
  }
  if (r.caps === "all") attrs.push(`data-caps="all"`);
  else if (r.caps === "small") attrs.push(`data-caps="small"`);
  if (r.charSpacing !== undefined && r.charSpacing !== 0) vars.push(`--ls:${n3(r.charSpacing)}`);
  return { style: vars.join(";"), attrs: attrs.join(" ") };
}

/** ParaStyle の CSS 変数とデータ属性を作る */
export function paraCssVars(p: ParaStyle, isListItem = false): { style: string; attrs: string } {
  const vars: string[] = [];
  const attrs: string[] = [];
  if (p.align) attrs.push(`data-al="${p.align}"`);
  if (!isListItem) {
    if (p.indentLeft !== undefined && p.indentLeft !== 0) vars.push(`--ml:${n3(p.indentLeft)}`);
    if (p.indentRight !== undefined && p.indentRight !== 0) vars.push(`--mr:${n3(p.indentRight)}`);
    if (p.firstLine !== undefined && p.firstLine !== 0) vars.push(`--ti:${n3(p.firstLine)}`);
  }
  if (p.spaceBefore !== undefined) vars.push(`--mt:${n3(p.spaceBefore)}`);
  if (p.spaceAfter !== undefined) vars.push(`--mb:${n3(p.spaceAfter)}`);
  if (p.lineHeight !== undefined) {
    if (p.lineHeightMode === "exact" || p.lineHeightMode === "atLeast") {
      vars.push(`--lh:calc(${n3(p.lineHeight)} * var(--pt))`);
    } else {
      vars.push(`--lh:${n3(Math.max(1, p.lineHeight * 1.15))}`);
    }
  }
  if (p.bg) vars.push(`--pbg:${p.bg}`);
  if (p.borders) {
    const bt = borderCss(p.borders.top);
    const bb = borderCss(p.borders.bottom);
    const bl = borderCss(p.borders.left);
    const br = borderCss(p.borders.right);
    if (bt && bt !== "none") vars.push(`--bt:${bt}`);
    if (bb && bb !== "none") vars.push(`--bb:${bb}`);
    if (bl && bl !== "none") vars.push(`--bl:${bl}`);
    if (br && br !== "none") vars.push(`--br:${br}`);
  }
  if (p.run) {
    const r = runCssVars(p.run);
    if (r.style) vars.push(r.style);
    if (r.attrs) attrs.push(r.attrs);
  }
  return { style: vars.join(";"), attrs: attrs.join(" ") };
}

/** セクションのページ CSS 変数 */
export function sectionCssVars(s: SectionLayout): string {
  const vars = [
    `--pw:${n3(s.width)}`,
    `--ph:${n3(s.height)}`,
    `--pmt:${n3(s.marginTop)}`,
    `--pmr:${n3(s.marginRight)}`,
    `--pmb:${n3(s.marginBottom)}`,
    `--pml:${n3(s.marginLeft)}`,
  ];
  if (s.cols > 1) {
    vars.push(`--cols:${s.cols}`, `--col-gap:${n3(s.colSpace)}`);
  }
  return vars.join(";");
}
