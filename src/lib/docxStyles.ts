/**
 * Word (.docx) の styles.xml 解析と継承解決（docDefaults → basedOn チェーン → 派生スタイル）。
 */

import {
  mergeBorders,
  mergeCellMargins,
  mergeParaStyle,
  mergeRunStyle,
  parseBorders,
  parseCellMargins,
  parseParaProps,
  parseRunProps,
  resolveShading,
  wAttr,
  wVal,
  type Borders,
  type CellMargins,
  type ParaStyle,
  type RunStyle,
  type TableStyle,
  type WordTheme,
} from "./docxDraw";
import { kid, kids, path } from "./ooxml";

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

  /** basedOn をルート側から派生側の順で収集する（循環参照を防ぐ） */
  private resolveChain(startId: string | null, type: "paragraph" | "character" | "table"): RawStyle[] {
    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur = startId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const st = this.raw.get(cur);
      if (!st || st.type !== type) break;
      chain.push(st);
      cur = st.basedOn;
    }
    chain.reverse();
    return chain;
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

    let acc: ParaStyle = { ...this.docDefaultPara, run: { ...this.docDefaultRun } };
    for (const st of this.resolveChain(id ?? this.defaultParaId, "paragraph")) {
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

    let acc: RunStyle = {};
    for (const st of this.resolveChain(id, "character")) acc = mergeRunStyle(acc, st.rPr);
    this.charCache.set(id, acc);
    return acc;
  }

  /** 表スタイル（basedOn をさかのぼって合成） */
  tableStyle(id: string | undefined): TableStyle {
    const key = id ?? this.defaultTableId ?? "";
    const cached = this.tableCache.get(key);
    if (cached) return cached;

    const acc: TableStyle = {};
    for (const st of this.resolveChain(id ?? this.defaultTableId, "table")) {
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
