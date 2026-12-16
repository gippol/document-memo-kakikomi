import DOMPurify from "dompurify";
import JSZip from "jszip";
import {
  borderCss,
  EMPTY_WORD_THEME,
  EMU_PER_PT,
  kid,
  kids,
  mergeBorders,
  mergeCellMargins,
  mergeParaStyle,
  mergeRunStyle,
  n3,
  paraCssVars,
  parseBorders,
  parseCellMargins,
  parseParaProps,
  parseRunProps,
  parseSection,
  parseTableWidth,
  parseWordTheme,
  path,
  resolveShading,
  runCssVars,
  sectionCssVars,
  twips,
  wAttr,
  wNum,
  WordNumbering,
  WordStyles,
  wVal,
  type Borders,
  type CellMargins,
  type ParaStyle,
  type RunStyle,
  type SectionLayout,
  type TableStyle,
  type WordTheme,
} from "./docxDraw";
import { customGeom, fillOf, lineOf, num, presetGeom, rid, type Geom } from "./pptxDraw";

export interface DocxHtml {
  html: string;
  /** 本文テキスト（版の判定に使う） */
  text: string;
  /** 変換できなかった要素などの警告（表示用） */
  warnings: string[];
  /** 見出しとして扱ったスタイル（スタイル名 → レベル） */
  headingStyles: Record<string, number>;
  /** 画像の blob URL。資料を閉じるときに revokeDocxUrls で解放する */
  urls: string[];
  /** 表示内容の比較用（html の blob URL を zip の中の画像の名前に置き換えたもの） */
  viewKey: string;
}

/**
 * 見出しスタイルの指定。スタイル名 → 見出しレベル (1〜6)。
 * 0 を指定すると、自動判定で見出しになったスタイルを普通の段落に戻す。
 */
export type HeadingOverrides = Record<string, number>;

export function revokeDocxUrls(urls: string[]): void {
  for (const u of urls) URL.revokeObjectURL(u);
}

const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li";
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
};

function parseXml(s: string): Element | null {
  const el = new DOMParser().parseFromString(s, "application/xml").documentElement;
  return el && el.localName !== "parsererror" ? el : null;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/");
  parts.pop();
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function safeHref(url: string): string | null {
  const t = url.trim();
  if (/^(https?:|mailto:)/i.test(t)) return t;
  return null;
}

function safeId(name: string): string {
  return `bm-${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

/**
 * styles.xml からアウトラインレベルを持つ段落スタイルを探し、見出しレベルを返す。
 * 基準スタイル（basedOn）から引き継いだアウトラインレベルも考慮する。
 * Word 組み込みの「見出し 1〜9」は標準で扱うので除く。
 */
export function detectHeadingStyles(stylesXml: string): Record<string, number> {
  const styles = new WordStyles(parseXml(stylesXml), EMPTY_WORD_THEME);
  return styles.detectHeadingStyles();
}

// ---------- ZIP パッケージ読込 ----------

interface Rel {
  type: string;
  target: string;
  external: boolean;
}

class WordPackage {
  private cache = new Map<string, Element | null>();
  private relCache = new Map<string, Map<string, Rel>>();
  private images = new Map<string, Promise<string | null>>();
  readonly urls: string[] = [];
  readonly urlTargets = new Map<string, string>();

  constructor(private zip: JSZip) {}

  async xml(part: string): Promise<Element | null> {
    if (!this.cache.has(part)) {
      const s = await this.zip.file(part)?.async("string");
      this.cache.set(part, s ? parseXml(s) : null);
    }
    return this.cache.get(part)!;
  }

  async rels(part: string): Promise<Map<string, Rel>> {
    if (this.relCache.has(part)) return this.relCache.get(part)!;
    const i = part.lastIndexOf("/");
    const relsPart = i >= 0 ? `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels` : `_rels/${part}.rels`;
    const root = await this.xml(relsPart);
    const out = new Map<string, Rel>();
    for (const r of root ? kids(root, "Relationship") : []) {
      const id = r.getAttribute("Id");
      const target = r.getAttribute("Target");
      if (!id || !target) continue;
      const external = r.getAttribute("TargetMode") === "External";
      out.set(id, { type: r.getAttribute("Type") ?? "", target: external ? target : resolvePart(part, target), external });
    }
    this.relCache.set(part, out);
    return out;
  }

  async relOfType(part: string, suffix: string): Promise<string | null> {
    for (const r of (await this.rels(part)).values()) {
      if (!r.external && r.type.endsWith(suffix)) return r.target;
    }
    return null;
  }

  async image(part: string, rId: string | null): Promise<{ url: string | null; unsupported: boolean }> {
    if (!rId) return { url: null, unsupported: false };
    const rel = (await this.rels(part)).get(rId);
    if (!rel || rel.external) return { url: null, unsupported: false };
    const ext = rel.target.split(".").pop()?.toLowerCase() ?? "";
    const mime = IMAGE_MIME[ext];
    if (!mime) return { url: null, unsupported: true };
    if (!this.images.has(rel.target)) {
      this.images.set(
        rel.target,
        (async () => {
          const f = this.zip.file(rel.target);
          if (!f) return null;
          if (typeof URL.createObjectURL === "function") {
            const bytes = await f.async("uint8array");
            const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: mime }));
            this.urls.push(url);
            this.urlTargets.set(url, rel.target);
            return url;
          }
          return `data:${mime};base64,${await f.async("base64")}`;
        })(),
      );
    }
    return { url: await this.images.get(rel.target)!, unsupported: false };
  }
}

// ---------- 変換コンテキスト ----------

interface Ctx {
  pkg: WordPackage;
  part: string;
  theme: WordTheme;
  styles: WordStyles;
  numbering: WordNumbering;
  overrides: HeadingOverrides;
  counts: Record<string, number>;
  /** 参照された脚注・文末脚注の ID（本文の出現順） */
  footnoteIds: string[];
  endnoteIds: string[];
}

// ---------- ブロック展開（w:sdt などの透過ラッパ） ----------

function flattenBlocks(container: Element): Element[] {
  const out: Element[] = [];
  for (const el of Array.from(container.children)) {
    if (el.localName === "sdt") {
      const content = kid(el, "sdtContent");
      if (content) out.push(...flattenBlocks(content));
    } else if (el.localName === "p" || el.localName === "tbl") {
      out.push(el);
    } else if (el.localName === "ins" || el.localName === "customXml") {
      out.push(...flattenBlocks(el));
    }
  }
  return out;
}

/** ヘッダー・フッターから表示用の短いプレーンテキストを抽出する（DOM テキストには混ぜない） */
function extractPlainText(root: Element | null): string {
  if (!root) return "";
  const lines: string[] = [];
  for (const p of Array.from(root.getElementsByTagNameNS("*", "p"))) {
    const parts: string[] = [];
    for (const t of Array.from(p.getElementsByTagNameNS("*", "t"))) {
      if (t.textContent) parts.push(t.textContent);
    }
    const line = parts.join("").trim();
    if (line) lines.push(line);
  }
  return lines.join(" / ").slice(0, 120);
}

// ---------- 図形・画像（w:drawing / w:pict） ----------

function shapeSvg(geom: Geom, fill: string, ln: { color: string; width: number; dash: boolean } | null): string {
  if (geom.kind !== "path") return "";
  const vars = [`--sf:${fill}`];
  if (ln) vars.push(`--ln:${ln.color}`, `--lw:${n3(ln.width)}`);
  const dash = ln?.dash ? ' stroke-dasharray="4 3"' : "";
  return `<svg class="w-geo" viewBox="0 0 1 1" preserveAspectRatio="none"><path d="${geom.d}" style="${vars.join(";")}"${dash}></path></svg>`;
}

interface DrawingResult {
  inline: string;
  blocks: string[];
}

async function renderDrawing(ctx: Ctx, drawing: Element): Promise<DrawingResult> {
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
    const inner = txbx ? await renderBlockList(ctx, flattenBlocks(txbx)) : "";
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
      const h = await renderBlockList(ctx, flattenBlocks(sub));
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
    const dmRid = rid(relIds, "dm");
    const dmTarget = dmRid ? (await ctx.pkg.rels(ctx.part)).get(dmRid)?.target : null;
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

async function renderPict(ctx: Ctx, pict: Element): Promise<DrawingResult> {
  let inline = "";
  const blocks: string[] = [];
  for (const imgData of Array.from(pict.getElementsByTagNameNS("*", "imagedata"))) {
    const rId = rid(imgData, "id") ?? imgData.getAttribute("o:relid");
    const { url, unsupported } = await ctx.pkg.image(ctx.part, rId);
    if (unsupported) ctx.counts.unsupportedImage = (ctx.counts.unsupportedImage ?? 0) + 1;
    if (url) inline += `<span class="w-img"><img data-src="${esc(url)}" alt=""></span>`;
  }
  for (const txbx of Array.from(pict.getElementsByTagNameNS("*", "txbxContent"))) {
    const inner = await renderBlockList(ctx, flattenBlocks(txbx));
    if (inner) blocks.push(`<div class="w-shape"><div class="w-shape-tx">${inner}</div></div>`);
  }
  return { inline, blocks };
}

// ---------- 段落内のインライン要素 ----------

interface InlineResult {
  html: string;
  /** <p> に入れられないブロック要素（テキストボックス・SmartArt） */
  blocks: string[];
  hasPageBreak: boolean;
  /** 空段落判定用: インラインのテキストまたは可視要素があるか */
  hasVisible: boolean;
}

interface FieldFrame {
  phase: "instr" | "result";
  instr: string;
  href: string | null;
  resultHtml: string[];
}

function parseHyperlinkField(instr: string): string | null {
  const m = /^\s*HYPERLINK\s+(?:\\l\s+)?"([^"]+)"/i.exec(instr);
  if (!m) return null;
  if (/\\l\s+"/i.test(instr)) return `#${safeId(m[1])}`;
  return safeHref(m[1]);
}

function wrapLink(href: string | null, inner: string): string {
  // ネストした <a> は HTML5 でタグが分断されるため、既に <a> を含む場合は包まない
  if (!href || !inner || /<a\b/i.test(inner)) return inner;
  return `<a href="${esc(href)}">${inner}</a>`;
}

function wrapRunContent(inner: string, directRun: RunStyle, paraRun: RunStyle): string {
  if (!inner) return "";
  // 直接指定（文字スタイル含む）がある項目だけインラインのタグ・CSS 変数にする
  const eff = mergeRunStyle(paraRun, directRun);
  let out = inner;

  // セマンティックタグ（mammoth 互換＋簡易モード対応）
  if (directRun.bold === true) out = `<strong>${out}</strong>`;
  if (directRun.italic === true) out = `<em>${out}</em>`;
  if (directRun.strike === true) out = `<del>${out}</del>`;
  if (directRun.vertAlign === "superscript") out = `<sup>${out}</sup>`;
  else if (directRun.vertAlign === "subscript") out = `<sub>${out}</sub>`;

  // 段落の既定と異なる見た目だけ CSS 変数として span に乗せる
  const delta: RunStyle = {};
  if (directRun.font && directRun.font !== paraRun.font) delta.font = directRun.font;
  if (directRun.size !== undefined && directRun.size !== paraRun.size) delta.size = directRun.size;
  if (directRun.color && directRun.color !== paraRun.color) delta.color = directRun.color;
  if (directRun.bg && directRun.bg !== paraRun.bg) delta.bg = directRun.bg;
  if (directRun.bold === false && paraRun.bold === true) delta.bold = false;
  if (directRun.italic === false && paraRun.italic === true) delta.italic = false;
  if (directRun.underline && directRun.underline !== "none" && directRun.underline !== paraRun.underline) {
    delta.underline = directRun.underline;
    delta.underlineColor = eff.underlineColor;
  }
  if (directRun.caps && directRun.caps !== "none" && directRun.caps !== paraRun.caps) delta.caps = directRun.caps;
  if (directRun.charSpacing !== undefined && directRun.charSpacing !== 0) delta.charSpacing = directRun.charSpacing;

  const { style, attrs } = runCssVars(delta);
  if (style || attrs) {
    const s = style ? ` style="${esc(style)}"` : "";
    const a = attrs ? ` ${attrs}` : "";
    out = `<span${s}${a}>${out}</span>`;
  }
  return out;
}

async function renderRun(ctx: Ctx, rEl: Element, paraRun: RunStyle, fields: FieldFrame[]): Promise<InlineResult> {
  const rawRun = parseRunProps(kid(rEl, "rPr"), ctx.theme);
  const charRun = rawRun.rStyle ? ctx.styles.charStyle(rawRun.rStyle) : {};
  const directRun = mergeRunStyle(charRun, rawRun);

  let buf = "";
  let flushed = "";
  const blocks: string[] = [];
  let hasPageBreak = false;
  let hasVisible = false;

  const pushCompleted = (html: string) => {
    if (!html) return;
    const parent = fields[fields.length - 1];
    if (parent?.phase === "result") parent.resultHtml.push(html);
    else if (!parent) flushed += html;
    hasVisible = true;
  };

  for (const ch of Array.from(rEl.children)) {
    const top = fields[fields.length - 1];
    switch (ch.localName) {
      case "rPr":
        break;
      case "fldChar": {
        const t = wAttr(ch, "fldCharType");
        if (t === "begin") {
          fields.push({ phase: "instr", instr: "", href: null, resultHtml: [] });
        } else if (t === "separate" && top?.phase === "instr") {
          top.href = parseHyperlinkField(top.instr);
          top.phase = "result";
        } else if (t === "end" && fields.length > 0) {
          const closed = fields.pop()!;
          const wrapped = wrapLink(closed.href, closed.resultHtml.join(""));
          // 既に各ランの書式が付いた結果なので、fldChar="end" の rPr で二重ラップしない
          pushCompleted(wrapped);
        }
        break;
      }
      case "instrText":
        if (top?.phase === "instr") top.instr += ch.textContent ?? "";
        break;
      case "t": {
        const txt = ch.textContent ?? "";
        if (txt) {
          buf += esc(txt);
          hasVisible = true;
        }
        break;
      }
      case "tab":
        buf += '<span class="w-tab">\t</span>';
        hasVisible = true;
        break;
      case "br": {
        const bt = wAttr(ch, "type");
        if (bt === "page") hasPageBreak = true;
        else {
          buf += "<br>";
          hasVisible = true;
        }
        break;
      }
      case "cr":
        buf += "<br>";
        hasVisible = true;
        break;
      case "noBreakHyphen":
        buf += "\u2011";
        hasVisible = true;
        break;
      case "softHyphen":
        buf += "\u00ad";
        break;
      case "sym": {
        const charHex = wAttr(ch, "char");
        if (charHex && /^[0-9a-f]+$/i.test(charHex)) {
          const cp = parseInt(charHex, 16);
          buf += esc(cp >= 0xf000 ? "•" : String.fromCodePoint(cp));
          hasVisible = true;
        }
        break;
      }
      case "drawing": {
        const d = await renderDrawing(ctx, ch);
        if (d.inline) {
          buf += d.inline;
          hasVisible = true;
        }
        if (d.blocks.length) blocks.push(...d.blocks);
        break;
      }
      case "pict": {
        const p = await renderPict(ctx, ch);
        if (p.inline) {
          buf += p.inline;
          hasVisible = true;
        }
        if (p.blocks.length) blocks.push(...p.blocks);
        break;
      }
      case "AlternateContent": {
        const choice = kid(ch, "Choice");
        const fallback = kid(ch, "Fallback");
        let inlineOut = "";
        const blockOut: string[] = [];
        const collect = async (holder: Element | undefined) => {
          if (!holder) return;
          for (const sub of Array.from(holder.children)) {
            if (sub.localName === "drawing") {
              const r = await renderDrawing(ctx, sub);
              inlineOut += r.inline;
              blockOut.push(...r.blocks);
            } else if (sub.localName === "pict") {
              const r = await renderPict(ctx, sub);
              inlineOut += r.inline;
              blockOut.push(...r.blocks);
            }
          }
        };
        await collect(choice);
        if (!inlineOut && blockOut.length === 0) await collect(fallback);
        if (inlineOut) {
          buf += inlineOut;
          hasVisible = true;
        }
        if (blockOut.length) blocks.push(...blockOut);
        break;
      }
      case "footnoteReference": {
        const id = wAttr(ch, "id");
        if (id && Number(id) > 0) {
          if (!ctx.footnoteIds.includes(id)) ctx.footnoteIds.push(id);
          const idx = ctx.footnoteIds.indexOf(id) + 1;
          buf += `<sup><a href="#fn-${esc(id)}" id="fnref-${esc(id)}">[${idx}]</a></sup>`;
          hasVisible = true;
        }
        break;
      }
      case "endnoteReference": {
        const id = wAttr(ch, "id");
        if (id && Number(id) > 0) {
          if (!ctx.endnoteIds.includes(id)) ctx.endnoteIds.push(id);
          const idx = ctx.endnoteIds.indexOf(id) + 1;
          buf += `<sup><a href="#en-${esc(id)}" id="enref-${esc(id)}">[${idx}]</a></sup>`;
          hasVisible = true;
        }
        break;
      }
      case "object":
        ctx.counts.ole = (ctx.counts.ole ?? 0) + 1;
        buf += '<span class="w-mark" data-label="埋め込みオブジェクト"></span>';
        hasVisible = true;
        break;
    }
  }

  const curField = fields[fields.length - 1];
  if (curField?.phase === "instr") return { html: flushed, blocks, hasPageBreak, hasVisible: !!flushed };
  const wrapped = wrapRunContent(buf, directRun, paraRun);
  if (curField?.phase === "result") {
    if (wrapped) curField.resultHtml.push(wrapped);
    return { html: flushed, blocks, hasPageBreak, hasVisible: !!flushed || !!wrapped };
  }
  return { html: flushed + wrapped, blocks, hasPageBreak, hasVisible };
}

async function renderInlineChildren(ctx: Ctx, parent: Element, paraRun: RunStyle, fields: FieldFrame[]): Promise<InlineResult> {
  let html = "";
  const blocks: string[] = [];
  let hasPageBreak = false;
  let hasVisible = false;

  for (const ch of Array.from(parent.children)) {
    switch (ch.localName) {
      case "pPr":
      case "del":
      case "bookmarkEnd":
      case "commentRangeStart":
      case "commentRangeEnd":
      case "proofErr":
        break;
      case "bookmarkStart": {
        const name = wAttr(ch, "name");
        if (name && !name.startsWith("_")) html += `<span id="${esc(safeId(name))}"></span>`;
        break;
      }
      case "r": {
        const res = await renderRun(ctx, ch, paraRun, fields);
        html += res.html;
        blocks.push(...res.blocks);
        if (res.hasPageBreak) hasPageBreak = true;
        if (res.hasVisible) hasVisible = true;
        break;
      }
      case "hyperlink": {
        const rId = rid(ch, "id");
        const anchor = wAttr(ch, "anchor");
        let href: string | null = null;
        if (rId) {
          const rel = (await ctx.pkg.rels(ctx.part)).get(rId);
          if (rel?.external) href = safeHref(rel.target);
        } else if (anchor) {
          href = `#${safeId(anchor)}`;
        }
        const sub = await renderInlineChildren(ctx, ch, paraRun, fields);
        blocks.push(...sub.blocks);
        if (sub.hasPageBreak) hasPageBreak = true;
        if (sub.hasVisible) hasVisible = true;
        html += wrapLink(href, sub.html);
        break;
      }
      case "ins":
      case "smartTag": {
        const sub = await renderInlineChildren(ctx, ch, paraRun, fields);
        html += sub.html;
        blocks.push(...sub.blocks);
        if (sub.hasPageBreak) hasPageBreak = true;
        if (sub.hasVisible) hasVisible = true;
        break;
      }
      case "sdt": {
        const content = kid(ch, "sdtContent");
        if (content) {
          const sub = await renderInlineChildren(ctx, content, paraRun, fields);
          html += sub.html;
          blocks.push(...sub.blocks);
          if (sub.hasPageBreak) hasPageBreak = true;
          if (sub.hasVisible) hasVisible = true;
        }
        break;
      }
      case "oMath":
      case "oMathPara": {
        ctx.counts.math = (ctx.counts.math ?? 0) + 1;
        const txt = Array.from(ch.getElementsByTagNameNS("*", "t"))
          .map((t) => t.textContent ?? "")
          .join("");
        if (txt) {
          html += `<span class="w-math">${esc(txt)}</span>`;
          hasVisible = true;
        }
        break;
      }
      case "AlternateContent": {
        const choice = kid(ch, "Choice");
        const fallback = kid(ch, "Fallback");
        const sub = choice ? await renderInlineChildren(ctx, choice, paraRun, fields) : { html: "", blocks: [], hasPageBreak: false, hasVisible: false };
        if (sub.hasVisible || sub.blocks.length > 0) {
          html += sub.html;
          blocks.push(...sub.blocks);
          if (sub.hasPageBreak) hasPageBreak = true;
          if (sub.hasVisible) hasVisible = true;
        } else if (fallback) {
          const fb = await renderInlineChildren(ctx, fallback, paraRun, fields);
          html += fb.html;
          blocks.push(...fb.blocks);
          if (fb.hasPageBreak) hasPageBreak = true;
          if (fb.hasVisible) hasVisible = true;
        }
        break;
      }
    }
  }
  return { html, blocks, hasPageBreak, hasVisible };
}

// ---------- 見出し・段落分類 ----------

interface ParaClassification {
  tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
  extraClass?: string;
  blockquote?: boolean;
}

function classifyParagraph(styleId: string | undefined, styleName: string | undefined, resolved: ParaStyle, overrides: HeadingOverrides): ParaClassification {
  // 1. フォルダ設定（docxHeadings）の上書きを最優先
  if (styleName && styleName in overrides) {
    const lvl = overrides[styleName];
    if (lvl === 0) return { tag: "p" };
    if (lvl >= 1 && lvl <= 6) return { tag: `h${lvl}` as ParaClassification["tag"] };
  }
  // 2. Word 組み込みスタイル
  const name = styleName ?? styleId ?? "";
  if (/^title$/i.test(name)) return { tag: "h1", extraClass: "doc-title" };
  if (/^subtitle$/i.test(name)) return { tag: "p", extraClass: "doc-subtitle" };
  if (/^(intense )?quote$/i.test(name)) return { tag: "p", blockquote: true };
  const hm = /^heading\s*([1-9])$/i.exec(name) ?? (styleId ? /^Heading([1-9])$/i.exec(styleId) : null);
  if (hm) {
    const lvl = Math.min(Number(hm[1]), 6);
    return { tag: `h${lvl}` as ParaClassification["tag"] };
  }
  // 3. スタイル継承・直接指定のアウトラインレベル
  if (resolved.outlineLvl !== undefined && Number.isInteger(resolved.outlineLvl) && resolved.outlineLvl >= 0 && resolved.outlineLvl <= 8) {
    const lvl = Math.min(resolved.outlineLvl + 1, 6);
    return { tag: `h${lvl}` as ParaClassification["tag"] };
  }
  return { tag: "p" };
}

// ---------- 表（w:tbl） ----------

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

async function renderTable(ctx: Ctx, tbl: Element): Promise<string> {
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

      const inner = await renderBlockList(ctx, flattenBlocks(cell.el), { para: cond.para, run: cond.run, inCell: true });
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

// ---------- ブロック列（段落・見出し・リスト・表） ----------

interface BlockOpts {
  para?: ParaStyle;
  run?: RunStyle;
  inCell?: boolean;
}

interface OpenList {
  ordered: boolean;
  ilvl: number;
}

async function renderBlockList(ctx: Ctx, blocks: Element[], opts: BlockOpts = {}): Promise<string> {
  const out: string[] = [];
  const listStack: OpenList[] = [];

  const closeListsTo = (depth: number) => {
    while (listStack.length > depth) {
      const top = listStack.pop()!;
      out.push(top.ordered ? "</ol>" : "</ul>");
    }
  };

  for (const el of blocks) {
    if (el.localName === "tbl") {
      closeListsTo(0);
      out.push(await renderTable(ctx, el));
      continue;
    }
    if (el.localName !== "p") continue;

    const pPr = kid(el, "pPr");
    const directPara = parseParaProps(pPr, ctx.theme);
    const basePara = ctx.styles.paraStyle(directPara.pStyle);
    // ECMA-376 の優先順: 既定段落スタイル(Normal) < 表スタイル < 明示的な段落スタイル < 直接指定
    const isDefaultStyle = !directPara.pStyle || directPara.pStyle === ctx.styles.defaultParaId;
    let combined = basePara;
    if (opts.para || opts.run) {
      const tblOverlay: ParaStyle = { ...(opts.para ?? {}), run: mergeRunStyle(opts.para?.run, opts.run) };
      combined = isDefaultStyle ? mergeParaStyle(basePara, tblOverlay) : mergeParaStyle(tblOverlay, basePara);
    }
    const resolved = mergeParaStyle(combined, directPara);

    const styleName = ctx.styles.nameOf(directPara.pStyle);
    const cls = classifyParagraph(directPara.pStyle, styleName, resolved, ctx.overrides);
    const paraRun = resolved.run ?? {};

    const fields: FieldFrame[] = [];
    const inline = await renderInlineChildren(ctx, el, paraRun, fields);
    // 閉じられていないフィールドがあれば外側から順に吐き出す
    for (const f of fields) {
      const rem = wrapLink(f.href, f.resultHtml.join(""));
      if (rem) {
        inline.html += rem;
        inline.hasVisible = true;
      }
    }

    if (resolved.pageBreakBefore && !opts.inCell) {
      closeListsTo(0);
      out.push('<div class="docx-pb" aria-hidden="true"></div>');
    }

    // 空段落は DOM テキストや data-para 番号を変えない非段落スペーサにする（図形ブロックだけある段落はそのままブロックを出す）
    if (!inline.hasVisible) {
      if (inline.blocks.length > 0) {
        closeListsTo(0);
        out.push(...inline.blocks);
      }
      if (inline.hasPageBreak && !opts.inCell) {
        closeListsTo(0);
        out.push('<div class="docx-pb" aria-hidden="true"></div>');
      } else if (inline.blocks.length === 0 && !opts.inCell) {
        const pv = paraCssVars(resolved);
        const s = pv.style ? ` style="${esc(pv.style)}"` : "";
        out.push(`<div class="w-blank"${s} aria-hidden="true"></div>`);
      }
      continue;
    }

    // リスト項目（見出しは TOC のため h1〜h6 を保ち、data-marker だけ付ける）
    const isHeading = cls.tag !== "p";
    const numId = resolved.numId;
    const ilvl = resolved.ilvl ?? 0;
    const hasNum = ctx.numbering.has(numId);

    if (hasNum && !isHeading) {
      const marker = ctx.numbering.next(numId!, ilvl);
      if (marker) {
        // ネストの深さを調整
        while (listStack.length > 0 && listStack[listStack.length - 1].ilvl > ilvl) {
          const top = listStack.pop()!;
          out.push(top.ordered ? "</ol>" : "</ul>");
        }
        if (listStack.length > 0 && listStack[listStack.length - 1].ilvl === ilvl && listStack[listStack.length - 1].ordered !== marker.ordered) {
          const top = listStack.pop()!;
          out.push(top.ordered ? "</ol>" : "</ul>");
        }
        if (listStack.length === 0 || listStack[listStack.length - 1].ilvl < ilvl) {
          listStack.push({ ordered: marker.ordered, ilvl });
          out.push(marker.ordered ? "<ol>" : "<ul>");
        }

        const pv = paraCssVars(resolved, true);
        const vars: string[] = [];
        if (pv.style) vars.push(pv.style);
        const ml = resolved.indentLeft ?? marker.indentLeft;
        const ti = resolved.firstLine ?? marker.firstLine;
        if (ml !== undefined) vars.push(`--ml:${n3(ml)}`);
        if (ti !== undefined) vars.push(`--ti:${n3(ti)}`);
        const attrs = [pv.attrs, `data-marker="${esc(marker.marker)}"`].filter(Boolean).join(" ");
        const styleAttr = vars.length ? ` style="${esc(vars.join(";"))}"` : "";
        out.push(`<li${styleAttr} ${attrs}>${inline.html}</li>`);
        if (inline.blocks.length > 0) {
          closeListsTo(0);
          out.push(...inline.blocks);
        }
        if (inline.hasPageBreak && !opts.inCell) {
          closeListsTo(0);
          out.push('<div class="docx-pb" aria-hidden="true"></div>');
        }
        continue;
      }
    }

    closeListsTo(0);

    // 番号付き見出し（1.1 節など）のマーカー
    let headingMarker = "";
    if (hasNum && isHeading) {
      const m = ctx.numbering.next(numId!, ilvl);
      if (m?.marker) headingMarker = ` data-marker="${esc(m.marker)}"`;
    }

    const pv = paraCssVars(resolved);
    const classAttr = cls.extraClass ? ` class="${cls.extraClass}"` : "";
    const styleAttr = pv.style ? ` style="${esc(pv.style)}"` : "";
    const extraAttrs = pv.attrs ? ` ${pv.attrs}` : "";
    const paraHtml = `<${cls.tag}${classAttr}${styleAttr}${extraAttrs}${headingMarker}>${inline.html}</${cls.tag}>`;
    out.push(cls.blockquote ? `<blockquote>${paraHtml}</blockquote>` : paraHtml);
    if (inline.blocks.length > 0) out.push(...inline.blocks);

    if (inline.hasPageBreak && !opts.inCell) {
      out.push('<div class="docx-pb" aria-hidden="true"></div>');
    }
  }

  closeListsTo(0);
  return out.join("");
}

// ---------- 脚注・文末脚注 ----------

async function renderNotesSection(ctx: Ctx, part: string, ids: string[], tagName: "footnote" | "endnote", prefix: "fn" | "en"): Promise<string> {
  if (ids.length === 0) return "";
  const root = await ctx.pkg.xml(part);
  if (!root) return "";
  const map = new Map<string, Element>();
  for (const el of kids(root, tagName)) {
    const id = wAttr(el, "id");
    if (id) map.set(id, el);
  }
  const items: string[] = [];
  const noteCtx: Ctx = { ...ctx, part };
  for (const id of ids) {
    const el = map.get(id);
    if (!el) continue;
    const inner = await renderBlockList(noteCtx, flattenBlocks(el));
    if (inner) items.push(`<li id="${prefix}-${esc(id)}">${inner}<a class="w-fn-back" href="#${prefix}ref-${esc(id)}" aria-label="本文に戻る">↩</a></li>`);
  }
  if (items.length === 0) return "";
  return `<section class="docx-notes"><ol>${items.join("")}</ol></section>`;
}

// ---------- セクション分割 ----------

interface BodySection {
  blocks: Element[];
  layout: SectionLayout;
}

function splitSections(body: Element): BodySection[] {
  const blocks = flattenBlocks(body);
  const bodySect = kid(body, "sectPr");
  const sections: BodySection[] = [];
  let current: Element[] = [];

  for (const el of blocks) {
    current.push(el);
    if (el.localName === "p") {
      const pSect = path(el, "pPr", "sectPr");
      if (pSect) {
        sections.push({ blocks: current, layout: parseSection(pSect) });
        current = [];
      }
    }
  }
  if (current.length > 0 || sections.length === 0) {
    sections.push({ blocks: current, layout: parseSection(bodySect) });
  }
  return sections;
}

// ---------- 全体 ----------

/**
 * .docx を表示用 HTML に変換する。
 * - Word の OOXML（document.xml / styles.xml / theme1.xml / numbering.xml 等）を直接解析
 * - 見た目（用紙幅・余白・フォント・色・揃え・インデント・罫線・表・箇条書き・画像・図形）は
 *   CSS 変数と data 属性で表現し、本文の DOM テキスト構造（アンカー・版判定・目次）を保つ
 * - DOMPurify で無害化し、段落ごとに data-para を付与
 */
export async function docxToHtml(data: ArrayBuffer, overrides: HeadingOverrides = {}): Promise<DocxHtml> {
  const zip = await JSZip.loadAsync(data);
  const pkg = new WordPackage(zip);
  try {
    const docPart = (await pkg.relOfType("", "/officeDocument")) ?? "word/document.xml";
    const docEl = await pkg.xml(docPart);
    if (!docEl) throw new Error(`${docPart} がありません`);
    const body = kid(docEl, "body");
    if (!body) throw new Error(`${docPart} に body がありません`);

    const themePart = await pkg.relOfType(docPart, "/theme");
    const theme = parseWordTheme(themePart ? await pkg.xml(themePart) : null);
    const stylesPart = (await pkg.relOfType(docPart, "/styles")) ?? "word/styles.xml";
    const stylesEl = await pkg.xml(stylesPart);
    const styles = new WordStyles(stylesEl, theme);
    const numPart = (await pkg.relOfType(docPart, "/numbering")) ?? "word/numbering.xml";
    const numEl = await pkg.xml(numPart);
    const numbering = new WordNumbering(numEl, styles);

    const detected = styles.detectHeadingStyles();
    const mergedHeadings: Record<string, number> = { ...detected, ...overrides };

    const counts: Record<string, number> = {};
    const footnoteIds: string[] = [];
    const endnoteIds: string[] = [];
    const docRels = await pkg.rels(docPart);

    const ctx: Ctx = { pkg, part: docPart, theme, styles, numbering, overrides, counts, footnoteIds, endnoteIds };
    const sections = splitSections(body);
    const sectionHtmls: string[] = [];

    for (const sec of sections) {
      const inner = await renderBlockList(ctx, sec.blocks);

      let hdrText = "";
      if (sec.layout.headerRid) {
        const target = docRels.get(sec.layout.headerRid)?.target;
        if (target) hdrText = extractPlainText(await pkg.xml(target));
      }
      let ftrText = "";
      if (sec.layout.footerRid) {
        const target = docRels.get(sec.layout.footerRid)?.target;
        if (target) ftrText = extractPlainText(await pkg.xml(target));
      }

      const hdrAttr = hdrText ? ` data-hdr="${esc(hdrText)}"` : "";
      const ftrAttr = ftrText ? ` data-ftr="${esc(ftrText)}"` : "";
      const style = sectionCssVars(sec.layout);
      const bodyWrap = sec.layout.cols > 1 ? `<div class="docx-cols">${inner}</div>` : inner;
      // .docx-page が container-type: inline-size（padding: 0）を受け持ち、内側の .docx-sheet が 100cqw で --pt と余白を計算する
      sectionHtmls.push(`<section class="docx-page" style="${style}"><div class="docx-sheet"${hdrAttr}${ftrAttr}>${bodyWrap}</div></section>`);
    }

    const fnPart = (await pkg.relOfType(docPart, "/footnotes")) ?? "word/footnotes.xml";
    const enPart = (await pkg.relOfType(docPart, "/endnotes")) ?? "word/endnotes.xml";
    const fnHtml = await renderNotesSection(ctx, fnPart, footnoteIds, "footnote", "fn");
    const enHtml = await renderNotesSection(ctx, enPart, endnoteIds, "endnote", "en");

    const rawHtml = sectionHtmls.join("") + fnHtml + enHtml;

    const warnings: string[] = [];
    if (counts.unsupportedImage) warnings.push(`表示できない形式の画像（EMF など）${counts.unsupportedImage} 個は目印だけを表示しています`);
    if (counts.chart) warnings.push(`グラフ ${counts.chart} 個は目印だけを表示しています`);
    if (counts.smartart) warnings.push(`SmartArt ${counts.smartart} 個は簡易表示しています`);
    if (counts.math) warnings.push(`Word 数式 ${counts.math} 個はテキストとして表示しています`);
    if (counts.ole) warnings.push(`埋め込みオブジェクト ${counts.ole} 個は目印だけを表示しています`);

    const tpl = document.createElement("template");
    tpl.innerHTML = DOMPurify.sanitize(rawHtml, {
      ADD_TAGS: ["section", "colgroup", "col"],
      ADD_ATTR: ["data-al", "data-u", "data-caps", "data-va", "data-marker", "data-hdr", "data-ftr", "data-label", "data-geo", "data-dash", "data-float", "aria-hidden", "aria-label"],
    });
    let i = 0;
    tpl.content.querySelectorAll(BLOCK_SELECTOR).forEach((el) => el.setAttribute("data-para", String(++i)));
    const made = new Set(pkg.urls);
    tpl.content.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((img) => {
      const u = img.getAttribute("data-src") ?? "";
      if (made.has(u) || u.startsWith("data:image/")) img.setAttribute("src", u);
      img.removeAttribute("data-src");
    });

    const out = tpl.innerHTML;
    let viewKey = out;
    for (const [u, t] of pkg.urlTargets) viewKey = viewKey.split(u).join(`zip:${t}`);

    return {
      html: out,
      text: tpl.content.textContent ?? "",
      warnings,
      headingStyles: Object.fromEntries(Object.entries(mergedHeadings).filter(([, l]) => l > 0)),
      urls: pkg.urls,
      viewKey,
    };
  } catch (e) {
    revokeDocxUrls(pkg.urls);
    throw e;
  }
}

export { sha256Hex } from "./hash";
