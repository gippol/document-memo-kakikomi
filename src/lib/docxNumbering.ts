/**
 * Word (.docx) の箇条書き・番号付きリスト（numbering.xml）の解析とカウンタ計算。
 */

import { twips, wAttr, wNum, wVal } from "./docxDraw";
import type { WordStyles } from "./docxStyles";
import { kid, kids, path } from "./ooxml";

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
