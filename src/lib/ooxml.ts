import DOMPurify from "dompurify";
import type JSZip from "jszip";

/**
 * OOXML（Word .docx / PowerPoint .pptx）共通の基盤。
 * - XML 探索・数値整形・HTML エスケープ
 * - ZIP パッケージ（パーツの XML・リレーション・画像 blob URL キャッシュ）
 * - DOMPurify 無害化・段落番号（data-para）付与・画像 URL 復元・viewKey 生成
 */

export const EMU_PER_PT = 12700;
export const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li";

/** 表示できる画像形式（EMF・WMF・TIFF などは目印だけにする） */
export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
};

// ---------- XML・文字列ヘルパー ----------

export function kids(el: Element | null | undefined, name: string): Element[] {
  return el ? Array.from(el.children).filter((c) => c.localName === name) : [];
}

export function kid(el: Element | null | undefined, name: string): Element | undefined {
  return el ? Array.from(el.children).find((c) => c.localName === name) : undefined;
}

export function path(el: Element | null | undefined, ...names: string[]): Element | undefined {
  let cur: Element | undefined = el ?? undefined;
  for (const n of names) cur = kid(cur, n);
  return cur;
}

export function num(el: Element | undefined, attr: string): number | null {
  const v = el?.getAttribute(attr);
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function rid(el: Element | undefined, local: string): string | null {
  if (!el) return null;
  return el.getAttributeNS(R_NS, local) || el.getAttribute(`r:${local}`) || null;
}

/** CSS の数値（長い小数を出さない） */
export function n3(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

export function parseXml(s: string): Element | null {
  const el = new DOMParser().parseFromString(s, "application/xml").documentElement;
  return el && el.localName !== "parsererror" ? el : null;
}

export function escHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** zip 内のパスを解決する（Target は rels のあるパーツからの相対パス） */
export function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/");
  parts.pop();
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export function revokeBlobUrls(urls: string[]): void {
  for (const u of urls) URL.revokeObjectURL(u);
}

// ---------- ZIP パッケージ ----------

export interface OoxmlRel {
  type: string;
  target: string;
  external: boolean;
}

export class OoxmlPackage {
  private cache = new Map<string, Element | null>();
  private relCache = new Map<string, Map<string, OoxmlRel>>();
  private images = new Map<string, Promise<string | null>>();
  /** 生成した blob URL 一覧（資料を閉じるときに解放する） */
  readonly urls: string[] = [];
  /** blob URL → zip 内のパーツパス（viewKey の比較用） */
  readonly urlTargets = new Map<string, string>();

  constructor(private zip: JSZip) {}

  async xml(part: string): Promise<Element | null> {
    if (!this.cache.has(part)) {
      const s = await this.zip.file(part)?.async("string");
      this.cache.set(part, s ? parseXml(s) : null);
    }
    return this.cache.get(part)!;
  }

  async rels(part: string): Promise<Map<string, OoxmlRel>> {
    if (this.relCache.has(part)) return this.relCache.get(part)!;
    const i = part.lastIndexOf("/");
    const relsPart = i >= 0 ? `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels` : `_rels/${part}.rels`;
    const root = await this.xml(relsPart);
    const out = new Map<string, OoxmlRel>();
    for (const r of root ? kids(root, "Relationship") : []) {
      const id = r.getAttribute("Id");
      const target = r.getAttribute("Target");
      if (!id || !target) continue;
      const external = r.getAttribute("TargetMode") === "External";
      out.set(id, {
        type: r.getAttribute("Type") ?? "",
        target: external ? target : resolvePart(part, target),
        external,
      });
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

  /** 内部リレーションの解決先パス（外部リンクや未定義は null） */
  async relTarget(part: string, rId: string | null): Promise<string | null> {
    if (!rId) return null;
    const rel = (await this.rels(part)).get(rId);
    return rel && !rel.external ? rel.target : null;
  }

  /**
   * パーツから rId で参照される画像の URL を返す。
   * 同じ画像は 1 つの blob URL を使い回す（blob URL が使えない jsdom では data URL）。
   */
  async image(part: string, rId: string | null): Promise<{ url: string | null; unsupported: boolean }> {
    const target = await this.relTarget(part, rId);
    if (!target) return { url: null, unsupported: false };
    const ext = target.split(".").pop()?.toLowerCase() ?? "";
    const mime = IMAGE_MIME[ext];
    if (!mime) return { url: null, unsupported: true };
    if (!this.images.has(target)) {
      this.images.set(
        target,
        (async () => {
          const f = this.zip.file(target);
          if (!f) return null;
          if (typeof URL.createObjectURL === "function") {
            const bytes = await f.async("uint8array");
            const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
            this.urls.push(url);
            this.urlTargets.set(url, target);
            return url;
          }
          return `data:${mime};base64,${await f.async("base64")}`;
        })(),
      );
    }
    return { url: await this.images.get(target)!, unsupported: false };
  }

  async imageUrl(part: string, rId: string | null): Promise<string | null> {
    return (await this.image(part, rId)).url;
  }
}

// ---------- HTML 後処理（無害化・段落番号・画像復元・viewKey） ----------

export interface FinalizeOoxmlOptions {
  addTags: string[];
  addAttr: string[];
}

export function finalizeOoxmlHtml(
  rawHtml: string,
  pkg: OoxmlPackage,
  opts: FinalizeOoxmlOptions,
): { html: string; text: string; viewKey: string } {
  const tpl = document.createElement("template");
  tpl.innerHTML = DOMPurify.sanitize(rawHtml, {
    ADD_TAGS: opts.addTags,
    ADD_ATTR: opts.addAttr,
  });
  let i = 0;
  tpl.content.querySelectorAll(BLOCK_SELECTOR).forEach((el) => el.setAttribute("data-para", String(++i)));
  // 画像の URL は、ここで作った blob URL か data URL だけ（無害化の後に入れる）
  const made = new Set(pkg.urls);
  tpl.content.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((img) => {
    const u = img.getAttribute("data-src") ?? "";
    if (made.has(u) || u.startsWith("data:image/")) img.setAttribute("src", u);
    img.removeAttribute("data-src");
  });
  const html = tpl.innerHTML;
  let viewKey = html;
  for (const [u, t] of pkg.urlTargets) viewKey = viewKey.split(u).join(`zip:${t}`);
  return { html, text: tpl.content.textContent ?? "", viewKey };
}
