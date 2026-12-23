import { api, errMsg } from "./api";
import { sha256Hex, sha256HexBytes } from "./hash";
import { loadKatex } from "./katex";
import { hasMarkdownMath } from "./markdownMath";
import type { PageImages, PdfCache } from "./pdf";
import type { HeadingOverrides } from "./docx";
import type { SheetBook } from "./sheet";

/** フォルダを開いた直後に自動オープンする資料のサイズ上限（10 MB） */
export const AUTO_OPEN_MAX_BYTES = 10 * 1024 * 1024;
/** 解析エラー時に再試行しないサイズしきい値（巨大ファイルを 4 回連続解析してメモリを圧迫するのを防ぐ） */
const LARGE_PARSE_NO_RETRY_BYTES = 10 * 1024 * 1024;

/** バイト数を読みやすい単位に整形する */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 再試行しても解決しない資料読み込みエラー（パスワード保護・未対応形式・巨大ファイルの解析失敗など） */
class NonRetryableDocError extends Error {
  readonly nonRetryable = true;
}

/** loadDocument で再試行すべきエラーか（サイズ超過・パスワード保護・権限外パス・未対応形式は即座に打ち切る） */
export function isRetryableLoadError(err: unknown): boolean {
  if (err instanceof NonRetryableDocError) return false;
  const msg = errMsg(err);
  if (
    msg.includes("サイズが大きすぎます") ||
    msg.includes("開いていないフォルダ") ||
    msg.includes("資料フォルダの外") ||
    msg.includes("不正なパス")
  ) {
    return false;
  }
  return true;
}

/**
 * 表示用に読み込んだ資料。
 * sha256 は「この版の資料に対するメモか」を判定するための値。
 * - Markdown: ファイルそのもののハッシュ
 * - Word: 本文テキストのハッシュ（Word は内容が同じでも保存のたびに ZIP の中身が変わるため。
 *   見出し設定の変更や書式だけの変更でもノートが「旧版」扱いにならない）
 * - Excel: シート名とセルの表示値のハッシュ（Word と同じ理由。書式だけの変更では旧版扱いにならない）
 * - PowerPoint: スライドの文字（発表者ノートを含む）のハッシュ（Word と同じ理由）
 * - PDF: ページの文字のハッシュ（書き出し直しで日時などのメタ情報だけ変わっても旧版扱いにしない）
 */
export type LoadedDoc =
  | { kind: "markdown"; content: string; sha256: string; encoding: string }
  | {
      kind: "docx";
      html: string;
      sha256: string;
      warnings: string[];
      headingStyles: Record<string, number>;
      /** 画像の blob URL（disposeDoc で解放する） */
      urls: string[];
      /** 表示内容の比較用（blob URL は読み込むたびに変わるので、画像の名前に置き換えたもの） */
      viewKey: string;
    }
  | { kind: "xlsx"; book: SheetBook; sha256: string; warnings: string[] }
  | {
      kind: "pptx";
      html: string;
      sha256: string;
      warnings: string[];
      slideCount: number;
      /** 画像の blob URL（disposeDoc で解放する） */
      urls: string[];
      /** 表示内容の比較用（blob URL は読み込むたびに変わるので、画像の名前に置き換えたもの） */
      viewKey: string;
    }
  | {
      kind: "pdf";
      html: string;
      sha256: string;
      warnings: string[];
      pageCount: number;
      images: PageImages;
      /** 描画結果のキャッシュのキー（PDF のバイト列から作る。文字が同じでも図が変われば変わる） */
      cacheKey: string;
    };

/** テキストとして表示する資料（Markdown / Word / PowerPoint / PDF） */
export type TextDoc = Exclude<LoadedDoc, { kind: "xlsx" }>;

/** 表示しなくなった資料の blob URL などを解放する（PDF のページ画像・PowerPoint の画像） */
export function disposeDoc(d: LoadedDoc): void {
  if (d.kind === "pdf") d.images.dispose();
  else if (d.kind === "pptx" || d.kind === "docx") for (const u of d.urls) URL.revokeObjectURL(u);
}

export interface LoadOptions {
  docxHeadings?: HeadingOverrides;
}

export type DocKind = LoadedDoc["kind"];

export function docKind(path: string): DocKind | null {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (/\.docx$/i.test(path)) return "docx";
  if (/\.(xlsx|xlsm|xls)$/i.test(path)) return "xlsx";
  if (/\.pptx$/i.test(path)) return "pptx";
  if (/\.pdf$/i.test(path)) return "pdf";
  return null;
}

async function loadOnce(root: string, path: string, opts: LoadOptions): Promise<LoadedDoc> {
  const kind = docKind(path);
  if (kind === "markdown") {
    const { content, sha256, encoding } = await api.readDocument(root, path);
    // 数式を含む Markdown は表示前に KaTeX を読み込んでおく（初回の描画から数式で出し、アンカー・ジャンプのずれを防ぐ）
    if (hasMarkdownMath(content)) {
      await loadKatex().catch(() => {
        /* 読み込めなければ元の文字のまま表示する */
      });
    }
    return { kind, content, sha256, encoding };
  }
  if (kind === "docx") {
    const bytes = await api.readDocumentBytes(root, path);
    // Word の OOXML 解析は開くときだけ読み込む
    const { docxToHtml } = await import("./docx");
    let converted;
    try {
      converted = await docxToHtml(bytes, opts.docxHeadings);
    } catch (e) {
      const msg = `Word ファイルを解析できません（${e instanceof Error ? e.message : e}）`;
      throw bytes.byteLength > LARGE_PARSE_NO_RETRY_BYTES ? new NonRetryableDocError(msg) : new Error(msg);
    }
    return {
      kind,
      html: converted.html,
      warnings: converted.warnings,
      headingStyles: converted.headingStyles,
      urls: converted.urls,
      viewKey: converted.viewKey,
      sha256: await sha256Hex(converted.text),
    };
  }
  if (kind === "xlsx") {
    const bytes = await api.readDocumentBytes(root, path);
    // SheetJS も大きいので Excel を開くときだけ読み込む
    const { xlsxToBook } = await import("./xlsx");
    let converted;
    try {
      converted = xlsxToBook(bytes);
    } catch (e) {
      const msg = `Excel ファイルを解析できません（${e instanceof Error ? e.message : e}）`;
      throw bytes.byteLength > LARGE_PARSE_NO_RETRY_BYTES ? new NonRetryableDocError(msg) : new Error(msg);
    }
    return { kind, book: converted.book, warnings: converted.warnings, sha256: await sha256Hex(converted.text) };
  }
  if (kind === "pptx") {
    const bytes = await api.readDocumentBytes(root, path);
    const { pptxToHtml } = await import("./pptx");
    let converted;
    try {
      converted = await pptxToHtml(bytes);
    } catch (e) {
      const msg = `PowerPoint ファイルを解析できません（${e instanceof Error ? e.message : e}）`;
      throw bytes.byteLength > LARGE_PARSE_NO_RETRY_BYTES ? new NonRetryableDocError(msg) : new Error(msg);
    }
    return {
      kind,
      html: converted.html,
      warnings: converted.warnings,
      slideCount: converted.slideCount,
      urls: converted.urls,
      viewKey: converted.viewKey,
      sha256: await sha256Hex(converted.text),
    };
  }
  if (kind === "pdf") {
    const bytes = await api.readDocumentBytes(root, path);
    // pdf.js も大きいので PDF を開くときだけ読み込む
    const { pdfToHtml, pdfCacheSeed } = await import("./pdf");
    // キャッシュは PDF の中身（バイト列）と描き方ごと。PDF が変われば別のキャッシュになる
    const key = await sha256Hex(`${await sha256HexBytes(bytes)}\n${pdfCacheSeed()}`);
    let converted;
    try {
      converted = await pdfToHtml(bytes, pdfCache(key));
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name === "PasswordException") throw new NonRetryableDocError("パスワード付きの PDF は開けません");
      const msg = `PDF ファイルを解析できません（${e instanceof Error ? e.message : e}）`;
      throw bytes.byteLength > LARGE_PARSE_NO_RETRY_BYTES ? new NonRetryableDocError(msg) : new Error(msg);
    }
    return {
      kind,
      html: converted.html,
      warnings: converted.warnings,
      pageCount: converted.pageCount,
      images: converted.images,
      cacheKey: key,
      sha256: await sha256Hex(converted.text),
    };
  }
  throw new NonRetryableDocError(`未対応の形式です: ${path}`);
}

/** PDF の描画結果を、アプリのキャッシュフォルダに読み書きする */
function pdfCache(key: string): PdfCache {
  return {
    async get(name) {
      const data = await api.pdfCacheGet(key, name);
      return data.byteLength > 0 ? data : null;
    },
    async put(name, data) {
      await api.pdfCachePut(key, name, new Uint8Array(await data.arrayBuffer()));
    },
  };
}

/**
 * 資料を読み込む。Word などは保存中に一瞬ファイルが消えたりロックされたりするため、少し待って再試行する。
 * サイズ超過・パスワード付き PDF・未対応形式・大容量ファイルの解析失敗など、再試行しても解決しないエラーは即座に失敗させる。
 */
export async function loadDocument(root: string, path: string, opts: LoadOptions = {}, retries = 3): Promise<LoadedDoc> {
  for (let i = 0; ; i++) {
    try {
      return await loadOnce(root, path, opts);
    } catch (e) {
      if (i >= retries || !isRetryableLoadError(e)) throw e;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}
