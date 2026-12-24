/**
 * Word (.docx) の図形・画像・SmartArt・グラフ（w:drawing / w:pict）を HTML 断片に変換する。
 */

import { flattenBlocks, type WordTheme } from "./docxDraw";
import { customGeom, fillOf, lineOf, presetGeom, type Geom } from "./drawingml";
import { EMU_PER_PT, escHtml as esc, kid, n3, num, path, rid, type OoxmlPackage } from "./ooxml";

export interface DrawingResult {
  inline: string;
  blocks: string[];
}

export interface DrawingContext {
  pkg: OoxmlPackage;
  part: string;
  theme: WordTheme;
  counts: Record<string, number>;
  renderBlocks(blocks: Element[]): Promise<string>;
}

function shapeSvg(geom: Geom, fill: string, ln: { color: string; width: number; dash: boolean } | null): string {
  if (geom.kind !== "path") return "";
  const vars = [`--sf:${fill}`];
  if (ln) vars.push(`--ln:${ln.color}`, `--lw:${n3(ln.width)}`);
  const dash = ln?.dash ? ' stroke-dasharray="4 3"' : "";
  return `<svg class="w-geo" viewBox="0 0 1 1" preserveAspectRatio="none"><path d="${geom.d}" style="${vars.join(";")}"${dash}></path></svg>`;
}

export async function renderDrawing(ctx: DrawingContext, drawing: Element): Promise<DrawingResult> {
  const anchor = kid(drawing, "anchor");
  const container = kid(drawing, "inline") ?? anchor;
  if (!container) return { inline: "", blocks: [] };

  const extent = kid(container, "extent");
  const wPt = (num(extent, "cx") ?? 0) / EMU_PER_PT;
  const hPt = (num(extent, "cy") ?? 0) / EMU_PER_PT;
  const docPr = kid(container, "docPr");
  const alt = docPr?.getAttribute("descr") || docPr?.getAttribute("title") || docPr?.getAttribute("name") || "";

  // 浮動配置（wp:anchor）の簡易的な回り込み・左右寄せ
  let floatAttr = "";
  if (anchor) {
    const hasWrap = !!(kid(anchor, "wrapSquare") || kid(anchor, "wrapTight") || kid(anchor, "wrapThrough"));
    const posH = kid(anchor, "positionH");
    const align = kid(posH, "align")?.textContent?.trim();
    if (hasWrap && (align === "right" || align === "left")) floatAttr = ` data-float="${align}"`;
    else if (align === "center") floatAttr = ' data-float="center"';
  }

  const graphicData = path(container, "graphic", "graphicData");
  if (!graphicData) return { inline: "", blocks: [] };
  const uri = graphicData.getAttribute("uri") ?? "";

  // 1. 画像（pic:pic）
  const pic = kid(graphicData, "pic");
  if (pic) {
    const blipFill = kid(pic, "blipFill");
    const blip = kid(blipFill, "blip");
    const embedRid = rid(blip, "embed");
    const { url, unsupported } = await ctx.pkg.image(ctx.part, embedRid);
    if (unsupported) ctx.counts.unsupportedImage = (ctx.counts.unsupportedImage ?? 0) + 1;
    if (!url) {
      const label = alt ? `画像: ${alt}` : "画像";
      return { inline: `<span class="w-mark" data-label="${esc(label)}"></span>`, blocks: [] };
    }
    const vars: string[] = [];
    if (wPt > 0) vars.push(`--iw:${n3(wPt)}`);
    if (hPt > 0) vars.push(`--ih:${n3(hPt)}`);
    // 切り抜き（a:srcRect）
    const srcRect = kid(blipFill, "srcRect");
    let cropVars = "";
    if (srcRect) {
      const l = (num(srcRect, "l") ?? 0) / 100000;
      const t = (num(srcRect, "t") ?? 0) / 100000;
      const r = (num(srcRect, "r") ?? 0) / 100000;
      const b = (num(srcRect, "b") ?? 0) / 100000;
      const cw = 1 - l - r;
      const ch = 1 - t - b;
      if ((l || t || r || b) && cw > 0.01 && ch > 0.01) {
        cropVars = ` style="--cl:${n3((-l / cw) * 100)}%;--ct:${n3((-t / ch) * 100)}%;--cw:${n3((1 / cw) * 100)}%;--ch:${n3((1 / ch) * 100)}%"`;
      }
    }
    const styleAttr = vars.length ? ` style="${vars.join(";")}"` : "";
    return { inline: `<span class="w-img"${styleAttr}${floatAttr}><img data-src="${esc(url)}" alt=""${cropVars}></span>`, blocks: [] };
  }

  // 2. WordprocessingML 図形・テキストボックス（wps:wsp）は <p> の外へ押し出すブロック要素にする
  const wsp = kid(graphicData, "wsp") ?? Array.from(graphicData.getElementsByTagNameNS("*", "wsp"))[0];
  if (wsp) {
    const spPr = kid(wsp, "spPr");
    const styleEl = kid(wsp, "style");
    const fill = fillOf(spPr, ctx.theme.theme);
    const ln = lineOf(spPr, styleEl, ctx.theme.theme);
    const prstEl = kid(spPr, "prstGeom");
    const custEl = kid(spPr, "custGeom");
    const adj = prstEl ? num(kid(kid(prstEl, "avLst"), "gd"), "fmla") : null;
    const geom: Geom = (custEl ? customGeom(custEl) : null) ?? presetGeom(prstEl?.getAttribute("prst"), adj, wPt || 120, hPt || 40);

    const txbx = path(wsp, "txbx", "txbxContent");
    const inner = txbx ? await ctx.renderBlocks(flattenBlocks(txbx)) : "";
    const vars: string[] = [];
    if (wPt > 0) vars.push(`--sw:${n3(wPt)}`);
    if (hPt > 0) vars.push(`--sh:${n3(hPt)}`);
    if (fill && fill.css !== "none" && geom.kind !== "path") vars.push(`--fill:${fill.css}`);
    if (ln && geom.kind !== "path") vars.push(`--ln:${ln.color}`, `--lw:${n3(ln.width)}`);
    if (geom.kind === "roundRect") vars.push(`--rad:${n3(geom.radius)}`);
    const geoAttr = ` data-geo="${geom.kind}"`;
    const dashAttr = ln?.dash && geom.kind !== "path" ? " data-dash" : "";
    const svg = shapeSvg(geom, fill?.solid ?? "none", ln);
    if (!inner && !fill && !ln) return { inline: "", blocks: [] };
    return { inline: "", blocks: [`<div class="w-shape" style="${vars.join(";")}"${geoAttr}${dashAttr}${floatAttr}>${svg}<div class="w-shape-tx">${inner}</div></div>`] };
  }

  // 3. グループ図形（wpg:wgp）内のテキストボックスを順に拾う
  const wgp = kid(graphicData, "wgp");
  if (wgp) {
    const parts: string[] = [];
    for (const sub of Array.from(wgp.getElementsByTagNameNS("*", "txbxContent"))) {
      const h = await ctx.renderBlocks(flattenBlocks(sub));
      if (h) parts.push(h);
    }
    if (parts.length > 0) return { inline: "", blocks: [`<div class="w-shape" style="--sw:${n3(wPt || 200)}"><div class="w-shape-tx">${parts.join("")}</div></div>`] };
  }

  // 4. グラフ・SmartArt
  if (uri.includes("/chart")) {
    ctx.counts.chart = (ctx.counts.chart ?? 0) + 1;
    return { inline: `<span class="w-mark" data-label="${esc(alt ? `グラフ: ${alt}` : "グラフ")}"></span>`, blocks: [] };
  }
  if (uri.includes("/diagram")) {
    ctx.counts.smartart = (ctx.counts.smartart ?? 0) + 1;
    const relIds = Array.from(graphicData.getElementsByTagNameNS("*", "relIds"))[0];
    const dmTarget = await ctx.pkg.relTarget(ctx.part, rid(relIds, "dm"));
    const dmXml = dmTarget ? await ctx.pkg.xml(dmTarget) : null;
    if (dmXml) {
      const items: string[] = [];
      for (const pt of Array.from(dmXml.getElementsByTagNameNS("*", "pt"))) {
        if (pt.getAttribute("type") === "pres") continue;
        const tx = Array.from(pt.getElementsByTagNameNS("*", "t"))
          .map((t) => t.textContent ?? "")
          .join("")
          .trim();
        if (tx) items.push(`<li>${esc(tx)}</li>`);
      }
      if (items.length > 0) return { inline: "", blocks: [`<div class="w-smart"><ul>${items.join("")}</ul></div>`] };
    }
    return { inline: `<span class="w-mark" data-label="SmartArt"></span>`, blocks: [] };
  }
  return { inline: "", blocks: [] };
}

export async function renderPict(ctx: DrawingContext, pict: Element): Promise<DrawingResult> {
  let inline = "";
  const blocks: string[] = [];
  for (const imgData of Array.from(pict.getElementsByTagNameNS("*", "imagedata"))) {
    const rId = rid(imgData, "id") ?? imgData.getAttribute("o:relid");
    const { url, unsupported } = await ctx.pkg.image(ctx.part, rId);
    if (unsupported) ctx.counts.unsupportedImage = (ctx.counts.unsupportedImage ?? 0) + 1;
    if (url) inline += `<span class="w-img"><img data-src="${esc(url)}" alt=""></span>`;
  }
  for (const txbx of Array.from(pict.getElementsByTagNameNS("*", "txbxContent"))) {
    const inner = await ctx.renderBlocks(flattenBlocks(txbx));
    if (inner) blocks.push(`<div class="w-shape"><div class="w-shape-tx">${inner}</div></div>`);
  }
  return { inline, blocks };
}
