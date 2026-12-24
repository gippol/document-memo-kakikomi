/**
 * Word (.docx) の表（w:tbl）を HTML テーブルに変換する。
 * 列グリッド・セル結合（gridSpan / vMerge）・条件付き書式（tblLook / tblStylePr）・罫線・余白を解決する。
 */

import {
  borderCss,
  flattenBlocks,
  mergeBorders,
  mergeCellMargins,
  mergeParaStyle,
  mergeRunStyle,
  parseBorders,
  parseCellMargins,
  parseTableWidth,
  resolveShading,
  twips,
  wAttr,
  wNum,
  wVal,
  type Borders,
  type CellMargins,
  type ParaStyle,
  type RunStyle,
  type TableStyle,
  type WordTheme,
} from "./docxDraw";
import type { WordStyles } from "./docxStyles";
import { escHtml as esc, kid, kids, n3 } from "./ooxml";

export interface TableContext {
  theme: WordTheme;
  styles: WordStyles;
  renderCellBlocks(blocks: Element[], opts: { para?: ParaStyle; run?: RunStyle; inCell: true }): Promise<string>;
}

interface TblLook {
  firstRow: boolean;
  lastRow: boolean;
  firstCol: boolean;
  lastCol: boolean;
  noHBand: boolean;
  noVBand: boolean;
}

function parseTblLook(el: Element | undefined): TblLook {
  if (!el) return { firstRow: true, lastRow: false, firstCol: false, lastCol: false, noHBand: false, noVBand: true };
  const hasExplicit = ["firstRow", "lastRow", "firstColumn", "lastColumn", "noHBand", "noVBand"].some((a) => wAttr(el, a) !== null);
  if (hasExplicit) {
    return {
      firstRow: wAttr(el, "firstRow") === "1",
      lastRow: wAttr(el, "lastRow") === "1",
      firstCol: wAttr(el, "firstColumn") === "1",
      lastCol: wAttr(el, "lastColumn") === "1",
      noHBand: wAttr(el, "noHBand") === "1",
      noVBand: wAttr(el, "noVBand") === "1",
    };
  }
  const bits = parseInt(wVal(el) ?? "0", 16) || 0;
  return {
    firstRow: !!(bits & 0x0020),
    lastRow: !!(bits & 0x0040),
    firstCol: !!(bits & 0x0080),
    lastCol: !!(bits & 0x0100),
    noHBand: !!(bits & 0x0200),
    noVBand: !!(bits & 0x0400),
  };
}

interface CellEntry {
  el: Element;
  col: number;
  colspan: number;
  rowspan: number;
  skip: boolean;
}

function resolveConditional(
  tblStyle: TableStyle,
  look: TblLook,
  r: number,
  rowCount: number,
  c: number,
  colCount: number,
): { borders?: Borders; cellBg?: string; run?: RunStyle; para?: ParaStyle } {
  const conds = tblStyle.conditionals;
  let borders: Borders | undefined;
  let cellBg: string | undefined;
  let run: RunStyle | undefined = tblStyle.run;
  let para: ParaStyle | undefined = tblStyle.para;
  if (!conds) return { borders, cellBg, run, para };

  const keys: string[] = [];
  if (!look.noHBand) {
    const dataRow = look.firstRow ? r - 1 : r;
    if (dataRow >= 0) keys.push(dataRow % 2 === 0 ? "band1Horz" : "band2Horz");
  }
  if (!look.noVBand) {
    const dataCol = look.firstCol ? c - 1 : c;
    if (dataCol >= 0) keys.push(dataCol % 2 === 0 ? "band1Vert" : "band2Vert");
  }
  if (look.firstCol && c === 0) keys.push("firstCol");
  if (look.lastCol && c === colCount - 1) keys.push("lastCol");
  if (look.lastRow && r === rowCount - 1) keys.push("lastRow");
  if (look.firstRow && r === 0) keys.push("firstRow");

  for (const k of keys) {
    const hit = conds[k];
    if (!hit) continue;
    borders = mergeBorders(borders, hit.borders);
    if (hit.cellBg) cellBg = hit.cellBg;
    run = mergeRunStyle(run, hit.run);
    para = mergeParaStyle(para, hit.para);
  }
  return { borders, cellBg, run, para };
}

export async function renderTable(ctx: TableContext, tbl: Element): Promise<string> {
  const tblPr = kid(tbl, "tblPr");
  const styleId = wVal(kid(tblPr, "tblStyle")) ?? undefined;
  const tblStyle = ctx.styles.tableStyle(styleId);
  const look = parseTblLook(kid(tblPr, "tblLook"));

  const tblBorders = mergeBorders(tblStyle.borders, parseBorders(kid(tblPr, "tblBorders"), ctx.theme));
  const tblMargins = mergeCellMargins(tblStyle.cellMargins, parseCellMargins(kid(tblPr, "tblCellMar")));
  const tblBg = resolveShading(kid(tblPr, "shd"), ctx.theme) ?? tblStyle.cellBg;
  const tblWidth = parseTableWidth(kid(tblPr, "tblW"));
  const tblJc = wVal(kid(tblPr, "jc"));
  const tblInd = twips(kid(tblPr, "tblInd"), "w");

  // 列グリッド（pt）
  const gridCols = kids(kid(tbl, "tblGrid"), "gridCol").map((gc) => twips(gc, "w") ?? 0);
  const gridTotal = gridCols.reduce((a, b) => a + b, 0);

  // 行とセルの行列（vMerge → rowspan を計算）
  const trEls = kids(tbl, "tr");
  const matrix: CellEntry[][] = [];
  const activeMerge = new Map<number, CellEntry>();

  for (const tr of trEls) {
    const row: CellEntry[] = [];
    const incremented = new Set<CellEntry>();
    let col = 0;
    for (const tc of kids(tr, "tc")) {
      const tcPr = kid(tc, "tcPr");
      const colspan = Math.max(1, wNum(kid(tcPr, "gridSpan")) ?? 1);
      const vmEl = kid(tcPr, "vMerge");
      const vmVal = vmEl ? wVal(vmEl) : null;
      const isContinue = !!vmEl && vmVal !== "restart";

      if (isContinue && activeMerge.has(col)) {
        const starter = activeMerge.get(col)!;
        if (!incremented.has(starter)) {
          starter.rowspan += 1;
          incremented.add(starter);
        }
        row.push({ el: tc, col, colspan, rowspan: 1, skip: true });
      } else {
        const entry: CellEntry = { el: tc, col, colspan, rowspan: 1, skip: false };
        if (vmEl && vmVal === "restart") {
          for (let k = col; k < col + colspan; k++) activeMerge.set(k, entry);
        } else {
          for (let k = col; k < col + colspan; k++) activeMerge.delete(k);
        }
        row.push(entry);
      }
      col += colspan;
    }
    matrix.push(row);
  }

  const rowCount = matrix.length;
  const colCount = Math.max(gridCols.length, ...matrix.map((r) => r.reduce((s, c) => s + c.colspan, 0)), 1);

  const colgroup =
    gridCols.length > 0 && gridTotal > 0
      ? `<colgroup>${gridCols.map((w) => `<col style="width:${n3((w / gridTotal) * 100)}%">`).join("")}</colgroup>`
      : "";

  const rowsHtml: string[] = [];
  for (let r = 0; r < rowCount; r++) {
    const tr = trEls[r];
    const trPr = kid(tr, "trPr");
    const trH = twips(kid(trPr, "trHeight"));
    const isHdr = !!kid(trPr, "tblHeader");
    const trStyle = trH ? ` style="--trh:${n3(trH)}"` : "";

    const cellsHtml: string[] = [];
    for (const cell of matrix[r]) {
      if (cell.skip) continue;
      const tcPr = kid(cell.el, "tcPr");
      const cond = resolveConditional(tblStyle, look, r, rowCount, cell.col, colCount);

      // セルの枠線（外周は top/bottom/left/right、内側は insideH/insideV）
      const effTblBorders = mergeBorders(tblBorders, cond.borders);
      const tcBorders = parseBorders(kid(tcPr, "tcBorders"), ctx.theme);
      const isTop = r === 0;
      const isBottom = r + cell.rowspan >= rowCount;
      const isLeft = cell.col === 0;
      const isRight = cell.col + cell.colspan >= colCount;

      const bt = tcBorders?.top ?? (isTop ? effTblBorders?.top : effTblBorders?.insideH);
      const bb = tcBorders?.bottom ?? (isBottom ? effTblBorders?.bottom : effTblBorders?.insideH);
      const bl = tcBorders?.left ?? (isLeft ? effTblBorders?.left : effTblBorders?.insideV);
      const br = tcBorders?.right ?? (isRight ? effTblBorders?.right : effTblBorders?.insideV);

      const bg = resolveShading(kid(tcPr, "shd"), ctx.theme) ?? cond.cellBg ?? tblBg;
      const mar: CellMargins | undefined = mergeCellMargins(tblMargins, parseCellMargins(kid(tcPr, "tcMar")));
      const tcW = parseTableWidth(kid(tcPr, "tcW"));
      const va = wVal(kid(tcPr, "vAlign"));

      const vars: string[] = [];
      const cssBt = borderCss(bt);
      const cssBb = borderCss(bb);
      const cssBl = borderCss(bl);
      const cssBr = borderCss(br);
      if (cssBt) vars.push(`--bt:${cssBt}`);
      if (cssBb) vars.push(`--bb:${cssBb}`);
      if (cssBl) vars.push(`--bl:${cssBl}`);
      if (cssBr) vars.push(`--br:${cssBr}`);
      if (bg) vars.push(`--cbg:${bg}`);
      if (mar?.top !== undefined) vars.push(`--pt-c:${n3(mar.top)}`);
      if (mar?.right !== undefined) vars.push(`--pr-c:${n3(mar.right)}`);
      if (mar?.bottom !== undefined) vars.push(`--pb-c:${n3(mar.bottom)}`);
      if (mar?.left !== undefined) vars.push(`--pl-c:${n3(mar.left)}`);
      if (tcW && !colgroup) vars.push(`--cw:${tcW}`);

      const attrs: string[] = [];
      if (cell.colspan > 1) attrs.push(`colspan="${cell.colspan}"`);
      if (cell.rowspan > 1) attrs.push(`rowspan="${cell.rowspan}"`);
      if (va === "center" || va === "bottom" || va === "top") attrs.push(`data-va="${va}"`);
      if (vars.length) attrs.push(`style="${esc(vars.join(";"))}"`);

      const inner = await ctx.renderCellBlocks(flattenBlocks(cell.el), { para: cond.para, run: cond.run, inCell: true });
      const cellTag = isHdr ? "th" : "td";
      cellsHtml.push(`<${cellTag}${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</${cellTag}>`);
    }
    rowsHtml.push(`<tr${trStyle}>${cellsHtml.join("")}</tr>`);
  }

  const wrapVars: string[] = [];
  if (tblWidth) wrapVars.push(`--tw:${tblWidth}`);
  else if (gridTotal > 0) wrapVars.push(`--tw:calc(${n3(gridTotal)} * var(--pt))`);
  if (tblInd) wrapVars.push(`--tind:${n3(tblInd)}`);
  const alignAttr = tblJc === "center" || tblJc === "right" ? ` data-al="${tblJc}"` : "";
  const styleAttr = wrapVars.length ? ` style="${esc(wrapVars.join(";"))}"` : "";
  // <table> タグ自体は属性なしにして構造をシンプルに保つ（書式は外側の .w-tbl の CSS 変数から継承）
  return `<div class="w-tbl"${styleAttr}${alignAttr}><table>${colgroup}${rowsHtml.join("")}</table></div>`;
}
