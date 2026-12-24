import JSZip from "jszip";
import {
  EMPTY_WORD_THEME,
  flattenBlocks,
  mergeParaStyle,
  mergeRunStyle,
  paraCssVars,
  parseParaProps,
  parseRunProps,
  parseSection,
  parseWordTheme,
  runCssVars,
  sectionCssVars,
  wAttr,
  type ParaStyle,
  type RunStyle,
  type SectionLayout,
  type WordTheme,
} from "./docxDraw";
import { renderDrawing, renderPict, type DrawingContext } from "./docxDrawing";
import { WordNumbering } from "./docxNumbering";
import { WordStyles } from "./docxStyles";
import { renderTable } from "./docxTable";
import { escHtml as esc, finalizeOoxmlHtml, kid, kids, n3, OoxmlPackage, parseXml, path, revokeBlobUrls, rid } from "./ooxml";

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

export { revokeBlobUrls as revokeDocxUrls };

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

// ---------- 変換コンテキスト ----------

interface Ctx {
  pkg: OoxmlPackage;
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

function drawingCtx(ctx: Ctx): DrawingContext {
  return {
    pkg: ctx.pkg,
    part: ctx.part,
    theme: ctx.theme,
    counts: ctx.counts,
    renderBlocks: (blocks) => renderBlockList(ctx, blocks),
  };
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
        const d = await renderDrawing(drawingCtx(ctx), ch);
        if (d.inline) {
          buf += d.inline;
          hasVisible = true;
        }
        if (d.blocks.length) blocks.push(...d.blocks);
        break;
      }
      case "pict": {
        const p = await renderPict(drawingCtx(ctx), ch);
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
        const dCtx = drawingCtx(ctx);
        const collect = async (holder: Element | undefined) => {
          if (!holder) return;
          for (const sub of Array.from(holder.children)) {
            if (sub.localName === "drawing") {
              const r = await renderDrawing(dCtx, sub);
              inlineOut += r.inline;
              blockOut.push(...r.blocks);
            } else if (sub.localName === "pict") {
              const r = await renderPict(dCtx, sub);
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
      out.push(
        await renderTable(
          {
            theme: ctx.theme,
            styles: ctx.styles,
            renderCellBlocks: (cellBlocks, cellOpts) => renderBlockList(ctx, cellBlocks, cellOpts),
          },
          el,
        ),
      );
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
  const pkg = new OoxmlPackage(zip);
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

    const ctx: Ctx = { pkg, part: docPart, theme, styles, numbering, overrides, counts, footnoteIds, endnoteIds };
    const sections = splitSections(body);
    const sectionHtmls: string[] = [];

    for (const sec of sections) {
      const inner = await renderBlockList(ctx, sec.blocks);

      const hdrTarget = sec.layout.headerRid ? await pkg.relTarget(docPart, sec.layout.headerRid) : null;
      const hdrText = hdrTarget ? extractPlainText(await pkg.xml(hdrTarget)) : "";
      const ftrTarget = sec.layout.footerRid ? await pkg.relTarget(docPart, sec.layout.footerRid) : null;
      const ftrText = ftrTarget ? extractPlainText(await pkg.xml(ftrTarget)) : "";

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

    const { html: out, text, viewKey } = finalizeOoxmlHtml(rawHtml, pkg, {
      addTags: ["section", "colgroup", "col"],
      addAttr: ["data-al", "data-u", "data-caps", "data-va", "data-marker", "data-hdr", "data-ftr", "data-label", "data-geo", "data-dash", "data-float", "aria-hidden", "aria-label"],
    });

    return {
      html: out,
      text,
      warnings,
      headingStyles: Object.fromEntries(Object.entries(mergedHeadings).filter(([, l]) => l > 0)),
      urls: pkg.urls,
      viewKey,
    };
  } catch (e) {
    revokeBlobUrls(pkg.urls);
    throw e;
  }
}

export { sha256Hex } from "./hash";
