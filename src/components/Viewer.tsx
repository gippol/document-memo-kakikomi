import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ViewerPrefs } from "../hooks/useViewerPrefs";
import { trimRange, type AnchorLocation } from "../lib/anchor";
import type { TextDoc } from "../lib/document";
import { headingElements, headingSpans, linesOfRange, locateInHtml, pageSpans, slideSpans, TextIndex, type PageSpan, type SlideSpan } from "../lib/dom";
import { renderKatex, useKatex, type Katex } from "../lib/katex";
import { hasMarkdownMath, remarkMath } from "../lib/markdownMath";
import { NOTE_KINDS, type NoteKind } from "../lib/noteMeta";
import type { HeadingSpan, PlaceOption } from "../lib/place";
import { LS_KEYS, lsGet, lsSet } from "../lib/storage";
import { lastAtOrAbove, notesPerEntry, tocByPage, tocEntries, topOf, type TocEntry } from "../lib/toc";
import { clampFloatPos, DOC_ZOOM_STEPS, PDF_ZOOM_STEPS, pdfScaleOf, stepZoom } from "../lib/viewerPrefs";
import { ViewerBar } from "./ViewerBar";

export interface HighlightSpec {
  id: string;
  start: number;
  end: number;
  stale: boolean;
  /** 種類ごとにマーカーの色を変える */
  kind: NoteKind;
  /** 赤シートで隠す */
  hidden?: boolean;
}

/** ハイライトの名前（CSS の ::highlight(...)）。種類ごとの色の上に、古い印（波線）・選択中・書きかけ・赤シートを重ねる */
const KIND_HIGHLIGHTS = NOTE_KINDS.map((k) => `note-${k}`);
const HIGHLIGHT_NAMES = [...KIND_HIGHLIGHTS, "note-stale", "note-active", "note-pending", "note-hidden"];

export interface TextSelection {
  start: number;
  end: number;
  quote: string;
}

export interface ViewerHandle {
  /** 範囲の位置情報（Markdown: 行 / Word: 段落・見出し） */
  locate(start: number, end: number): AnchorLocation;
  scrollToRange(start: number, end: number): void;
  /** スライド番号・ページ番号（1 始まり）の先頭へ移動（文字の無いページ・スライドにも対応） */
  scrollToUnit(no: number): void;
  /**
   * いま見ている場所（広い順）。全体メモの付け先に使う。
   * PowerPoint: 表示中のスライド / PDF: 画面上部にかかる見出しの節と表示中のページ / Word・Markdown: 画面上部にかかる見出しの節
   */
  currentPlaces(): PlaceOption[];
}

interface Props {
  ref: Ref<ViewerHandle>;
  doc: TextDoc;
  /** 資料フォルダからの相対パス（相対画像の解決とフォルダ外参照の防止に使う） */
  docPath: string;
  highlights: HighlightSpec[];
  activeId: string | null;
  pending: { start: number; end: number } | null;
  /** slides は PowerPoint、pages は PDF のときだけ中身がある */
  onTextReady(text: string, slides: SlideSpan[], pages: PageSpan[], headings: HeadingSpan[]): void;
  onSelectionChange(sel: TextSelection | null): void;
  onAddNote(): void;
  onClickOffset(offset: number): void;
  prefs: ViewerPrefs;
}

/** hast の要素に元 Markdown の行番号を data-sl / data-el として付与する */
function rehypeSourceLines() {
  type HNode = {
    type: string;
    properties?: Record<string, unknown>;
    position?: { start: { line: number }; end: { line: number } };
    children?: HNode[];
  };
  const walk = (n: HNode) => {
    if (n.type === "element" && n.position) {
      n.properties = { ...n.properties, dataSl: n.position.start.line, dataEl: n.position.end.line };
    }
    n.children?.forEach(walk);
  };
  return (tree: HNode) => walk(tree);
}

/**
 * Markdown 内の相対画像パスを、資料フォルダからの相対パスへ解決する。
 * 絶対パス・ドライブレター・スキーム付き URL・`..` で資料フォルダ外へ出るパスは null を返す。
 */
export function resolveRelativeImage(docRelPath: string, src: string): string | null {
  const cleaned = src.trim().split(/[?#]/, 1)[0].replace(/\\/g, "/");
  if (!cleaned) return null;
  if (cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) {
    return null;
  }
  const parts = docRelPath.replace(/\\/g, "/").split("/");
  parts.pop();
  for (const rawSeg of cleaned.split("/")) {
    let seg: string;
    try {
      seg = decodeURIComponent(rawSeg);
    } catch {
      // ファイル名に生の "%" を含む場合（例: 売上100%.png）はそのまま扱う
      seg = rawSeg;
    }
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    // デコード後にパス区切りやドライブ指定が混入したものは拒否
    if (seg.includes("/") || seg.includes("\\") || /^[a-zA-Z]:/.test(seg)) return null;
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeSourceLines];

type MathElementProps = Record<string, unknown> & {
  className?: string;
  "data-math"?: string;
  "data-math-raw"?: string;
};

/** Markdown 本文中の数式要素（KaTeX は output: "html" を使い、TextIndex の重複テキストを防ぐ） */
function DocMath({
  tag,
  tex,
  raw,
  display,
  katex,
  className,
  rest,
}: {
  tag: "div" | "span";
  tex: string;
  raw: string;
  display: boolean;
  katex: Katex | null;
  className?: string;
  rest: Record<string, unknown>;
}) {
  const html = useMemo(() => (katex ? renderKatex(katex, tex, display, "html") : null), [katex, tex, display]);
  const Tag = tag;
  if (!html) {
    return (
      <Tag {...rest} className={className}>
        {raw}
      </Tag>
    );
  }
  if ("error" in html) {
    return (
      <Tag {...rest} className={className ? `${className} math-error` : "math-error"} title={`数式を表示できません: ${html.error}`}>
        {raw}
      </Tag>
    );
  }
  return <Tag {...rest} className={className} dangerouslySetInnerHTML={{ __html: html.ok }} />;
}

const Markdown = memo(function Markdown({ content, docPath, katex }: { content: string; docPath: string; katex: Katex | null }) {
  const components: Components = {
    // クリック処理は本文コンテナでまとめて行う
    a: ({ href, children, node: _node, ...rest }) => (
      <a {...rest} href={href} title={href}>
        {children}
      </a>
    ),
    img: ({ src, alt, node: _node, ...rest }) => {
      const s = typeof src === "string" ? src : "";
      // 外部の画像は読み込まない（資料を開いたことが外部に伝わるのを防ぐ）。クリックでブラウザで開く。
      // 目印の文字は CSS で表示し、アンカーの基準テキストには含めない
      if (/^https?:/i.test(s)) {
        return <a href={s} title={s} className="remote-img" data-label={`外部画像: ${alt || s}`} />;
      }
      if (!s) return <img {...rest} alt={alt} />;
      if (/^data:image\//i.test(s)) return <img {...rest} src={s} alt={alt} />;
      const rel = resolveRelativeImage(docPath, s);
      if (!rel) {
        return <span className="remote-img" title={s} data-label={`フォルダ外の画像: ${alt || s}`} />;
      }
      return <img {...rest} src={convertFileSrc(rel, "docasset")} alt={alt} />;
    },
    div: ({ node: _node, children, ...rawProps }) => {
      const { "data-math": tex, "data-math-raw": raw, className, ...rest } = rawProps as MathElementProps;
      if (typeof tex === "string") {
        return <DocMath tag="div" tex={tex} raw={typeof raw === "string" ? raw : `$$\n${tex}\n$$`} display katex={katex} className={className} rest={rest} />;
      }
      return (
        <div {...rest} className={className}>
          {children}
        </div>
      );
    },
    span: ({ node: _node, children, ...rawProps }) => {
      const { "data-math": tex, "data-math-raw": raw, className, ...rest } = rawProps as MathElementProps;
      if (typeof tex === "string") {
        const display = typeof className === "string" && className.split(/\s+/).includes("math-display");
        return (
          <DocMath
            tag="span"
            tex={tex}
            raw={typeof raw === "string" ? raw : display ? `$$${tex}$$` : `$${tex}$`}
            display={display}
            katex={katex}
            className={className}
            rest={rest}
          />
        );
      }
      return (
        <span {...rest} className={className}>
          {children}
        </span>
      );
    },
  };
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components}>
      {content}
    </ReactMarkdown>
  );
});

function setHighlight(name: string, ranges: Range[], priority: number) {
  if (!("highlights" in CSS)) return;
  if (ranges.length === 0) {
    CSS.highlights.delete(name);
    return;
  }
  const h = new Highlight(...ranges);
  h.priority = priority;
  CSS.highlights.set(name, h);
}

export function Viewer(props: Props) {
  const { ref, doc, docPath, highlights, activeId, pending, prefs } = props;
  const docKey = doc.kind === "markdown" ? doc.content : doc.html;
  const mdContent = doc.kind === "markdown" ? doc.content : "";
  const needsMath = useMemo(() => mdContent !== "" && hasMarkdownMath(mdContent), [mdContent]);
  const katex = useKatex(needsMath);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [floatPos, setFloatPos] = useState<{ top: number; left: number } | null>(null);
  const [pdfFitPct, setPdfFitPct] = useState(100);
  const [textVersion, setTextVersion] = useState(0);
  const [slides, setSlides] = useState<SlideSpan[]>([]);
  const [pages, setPages] = useState<PageSpan[]>([]);
  /** 一覧で示す「いまのスライド／ページ」の番号 */
  const [currentSlide, setCurrentSlide] = useState(1);
  /** Word・Markdown の見出しの目次と、いま読んでいる節（目次の項目番号） */
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [currentHeading, setCurrentHeading] = useState(0);
  const [tocOpen, setTocOpen] = useState(() => lsGet(LS_KEYS.tocOpen) !== "0");
  /** PowerPoint の表示: 図（位置・書式どおり）か、文字のカード。同じ HTML を CSS で切り替えるので、アンカーには影響しない */
  const [pptxView, setPptxView] = useState<"layout" | "cards">(() => (lsGet(LS_KEYS.pptxView) === "cards" ? "cards" : "layout"));
  /** Word の表示: 紙面（書式・余白・表罫線どおり）か、簡易（構造のみ）。同じ HTML を CSS で切り替えるので、アンカーには影響しない */
  const [docxView, setDocxView] = useState<"layout" | "simple">(() => (lsGet(LS_KEYS.docxView) === "simple" ? "simple" : "layout"));
  /**
   * 目次から移動した見出し。利用者が自分でスクロールするまでは、これを「いまの節」にする
   * （資料の末尾の短い節は画面の上 1/3 まで来ないため）
   */
  const jumpedRef = useRef<number | null>(null);
  const tocNavRef = useRef<HTMLElement>(null);
  /** 描画した本文のテキスト索引（本文が変わるたびに作り直す） */
  const indexRef = useRef<TextIndex | null>(null);
  /** スクロール追従に使う見出し・スライド／ページ要素のキャッシュ（DOM 変更時だけ取り直す） */
  const headingElsRef = useRef<HTMLElement[]>([]);
  const unitElsRef = useRef<{ no: number; el: HTMLElement }[]>([]);
  const scrollRafRef = useRef<number | null>(null);
  const syncScrollRef = useRef<() => void>(() => {});
  const cbRef = useRef(props);
  cbRef.current = props;

  // PowerPoint・PDF: スライド／ページの区切り（data-slide / data-page）
  const unitAttr = doc.kind === "pdf" ? "page" : "slide";

  useImperativeHandle(ref, () => ({
    locate(start, end) {
      const body = bodyRef.current;
      const r = indexRef.current?.rangeAt(start, end);
      if (!body || !r) return {};
      // Markdown も議事録で議題ごとにまとめられるよう、直前の見出しを記録する
      return doc.kind === "markdown" ? { ...linesOfRange(r), heading: locateInHtml(body, r).heading } : locateInHtml(body, r);
    },
    currentPlaces() {
      if (slides.length > 0) {
        const s = slides.find((x) => x.no === currentSlide);
        return s ? [{ scope: "slide", slide: s.no, slideId: s.id, heading: s.title || undefined }] : [];
      }
      // 目次で示している節と同じもの（見出しより前を見ているときは無し）
      const i = headingAtLine();
      const heading: PlaceOption[] = i >= 0 && toc[i] ? [{ scope: "heading", heading: toc[i].text }] : [];
      // PDF は見出しの節とページの両方（節は複数ページにまたがることがあるので節が広い側）
      return pages.length > 0 ? [...heading, { scope: "page", page: currentSlide }] : heading;
    },
    scrollToRange(start, end) {
      const sc = scrollRef.current;
      const r = indexRef.current?.rangeAt(start, end);
      if (!r || !sc) return;
      jumpedRef.current = null;
      const rect = r.getBoundingClientRect();
      const scRect = sc.getBoundingClientRect();
      sc.scrollTo({ top: sc.scrollTop + rect.top - scRect.top - sc.clientHeight / 3, behavior: "smooth" });
    },
    scrollToUnit(no) {
      jumpedRef.current = null;
      goSlide(no);
    },
  }));

  // 描画後のテキストをアンカー基準として親へ渡す
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    const index = new TextIndex(body);
    indexRef.current = index;
    const spans = slideSpans(body, index);
    const ps = pageSpans(body, index);
    setSlides(spans);
    setPages(ps);
    const maxUnit = spans.length > 0 ? spans.length : ps.length;
    setCurrentSlide((c) => (maxUnit > 0 ? Math.min(c, maxUnit) : 1));
    // PDF の見出しは構造・しおりから作ったもの（pdf.ts）。左のページ一覧の中に目次として出す
    const hs = spans.length > 0 ? [] : headingSpans(body, index);
    headingElsRef.current = spans.length > 0 ? [] : headingElements(body);
    unitElsRef.current =
      doc.kind === "pdf" || doc.kind === "pptx"
        ? Array.from(body.querySelectorAll<HTMLElement>(`section[data-${unitAttr}]`), (el) => ({
            no: Number(el.dataset[unitAttr]),
            el,
          }))
        : [];
    setToc(tocEntries(hs, index.text.length));
    jumpedRef.current = null;
    setCurrentHeading(0);
    cbRef.current.onTextReady(index.text, spans, ps, hs);
    setTextVersion((v) => v + 1);
    setFloatPos(null);
  }, [doc.kind, docKey, katex, unitAttr]);

  // PDF: 表示倍率（幅合わせ / 手動ズーム）を --total-scale-factor に反映する（文字の層も一緒に伸び縮みする）
  useEffect(() => {
    const sc = scrollRef.current;
    const body = bodyRef.current;
    if (doc.kind !== "pdf" || !sc || !body) return;
    const pageW = Math.max(
      0,
      ...Array.from(body.querySelectorAll<HTMLElement>("section[data-page]"), (s) => Number(s.style.getPropertyValue("--page-w")) || 0),
    );
    if (!pageW) return;
    const apply = () => {
      const pad = parseFloat(getComputedStyle(body).paddingLeft) + parseFloat(getComputedStyle(body).paddingRight);
      const { scale, pct } = pdfScaleOf(prefs.pdfZoom, sc.clientWidth, pad, pageW);
      body.style.setProperty("--total-scale-factor", scale.toFixed(3));
      setPdfFitPct(pct);
    };
    apply();
    if (prefs.pdfZoom !== "fit") return;
    const ro = new ResizeObserver(apply);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [doc.kind, docKey, prefs.pdfZoom]);

  // PowerPoint（図モード）: 手動ズーム時は表示欄の幅を基準に拡大・縮小する
  useEffect(() => {
    const sc = scrollRef.current;
    const body = bodyRef.current;
    if (doc.kind !== "pptx" || pptxView !== "layout" || !sc || !body) return;
    if (prefs.docZoom === 100) {
      body.style.removeProperty("--pptx-base-w");
      return;
    }
    const update = () => {
      const baseW = Math.min(1100, Math.max(320, sc.clientWidth));
      body.style.setProperty("--pptx-base-w", `${baseW}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(sc);
    return () => {
      ro.disconnect();
      body.style.removeProperty("--pptx-base-w");
    };
  }, [doc.kind, docKey, pptxView, prefs.docZoom]);

  // PDF: ページ画像は、表示欄とその上下 1 画面分にあるページだけ描く（全ページ描くと大きい PDF で十数秒かかる）。
  // 一度に 1 ページずつ、表示欄の中心に近いページから描く。未描画ページは CSS（::before）で読み込み表示を出す
  useEffect(() => {
    const sc = scrollRef.current;
    const body = bodyRef.current;
    if (doc.kind !== "pdf" || !sc || !body) return;
    const images = doc.images;
    const wanted = new Map<number, HTMLElement>();
    /** この doc の版で既に描き終えたページ番号（文字の HTML が同じ再読込でも、新しい版の画像を描き直すため img.src は見ない） */
    const loaded = new Set<number>();
    /** 描けなかった回数。表示欄の近くにあるうちは、少し待って 3 回までやり直す */
    const failures = new Map<number, number>();
    const near = new Set<number>();
    const retryTimers = new Set<ReturnType<typeof setTimeout>>();
    let busy = false;
    let stopped = false;
    body.querySelectorAll<HTMLElement>("section[data-page]").forEach((s) => {
      delete s.dataset.pageState;
      s.querySelector<HTMLImageElement>("img.pdf-img")?.removeAttribute("src");
    });
    const nearest = () => {
      const mid = sc.getBoundingClientRect().top + sc.clientHeight / 2;
      let best: [number, HTMLElement] | null = null;
      let bestD = Infinity;
      for (const [no, s] of wanted) {
        const r = s.getBoundingClientRect();
        const d = Math.abs((r.top + r.bottom) / 2 - mid);
        if (d < bestD) [best, bestD] = [[no, s], d];
      }
      return best;
    };
    const pump = async () => {
      if (busy) return;
      busy = true;
      try {
        for (let next = nearest(); next && !stopped; next = nearest()) {
          const [no, section] = next;
          wanted.delete(no);
          const img = section.querySelector<HTMLImageElement>("img.pdf-img");
          if (!img || loaded.has(no)) continue;
          try {
            const url = await images.url(no);
            if (!stopped) {
              const markLoaded = () => {
                if (!stopped) section.dataset.pageState = "loaded";
              };
              img.onload = markLoaded;
              img.onerror = () => {
                if (!stopped) section.dataset.pageState = "error";
              };
              img.src = url;
              if (img.complete && img.naturalWidth > 0) markLoaded();
              loaded.add(no);
            }
          } catch (e) {
            if (stopped) break;
            console.warn(`p.${no} を描けません`, e);
            const n = (failures.get(no) ?? 0) + 1;
            failures.set(no, n);
            if (n < 3) {
              const t = setTimeout(() => {
                retryTimers.delete(t);
                if (stopped || !near.has(no)) return;
                wanted.set(no, section);
                void pump();
              }, 1000 * n);
              retryTimers.add(t);
            } else {
              section.dataset.pageState = "error";
            }
          }
        }
      } finally {
        busy = false;
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const s = e.target as HTMLElement;
          const no = Number(s.dataset.page);
          if (e.isIntersecting) {
            near.add(no);
            wanted.set(no, s);
          } else {
            near.delete(no);
            wanted.delete(no);
          }
        }
        void pump();
      },
      { root: sc, rootMargin: "100% 0px" },
    );
    body.querySelectorAll<HTMLElement>("section[data-page]").forEach((s) => io.observe(s));
    return () => {
      stopped = true;
      io.disconnect();
      retryTimers.forEach(clearTimeout);
      body.querySelectorAll<HTMLImageElement>("img.pdf-img").forEach((img) => {
        img.onload = null;
        img.onerror = null;
      });
    };
  }, [doc, docKey]);

  // ハイライト描画
  useEffect(() => {
    const index = indexRef.current;
    if (!index) return;
    const byKind = new Map<NoteKind, Range[]>(NOTE_KINDS.map((k) => [k, []]));
    const stale: Range[] = [];
    const active: Range[] = [];
    const hidden: Range[] = [];
    for (const h of highlights) {
      const r = index.rangeAt(h.start, h.end);
      if (!r) continue;
      if (h.hidden) hidden.push(r);
      if (h.id === activeId) {
        active.push(r);
        continue;
      }
      byKind.get(h.kind)?.push(r);
      if (h.stale) stale.push(r);
    }
    const pend = pending ? index.rangeAt(pending.start, pending.end) : null;
    for (const k of NOTE_KINDS) setHighlight(`note-${k}`, byKind.get(k)!, 1);
    setHighlight("note-stale", stale, 2);
    setHighlight("note-active", active, 3);
    setHighlight("note-pending", pend ? [pend] : [], 4);
    setHighlight("note-hidden", hidden, 5);
  }, [highlights, activeId, pending, textVersion]);

  useEffect(
    () => () => {
      if ("highlights" in CSS) HIGHLIGHT_NAMES.forEach((n) => CSS.highlights.delete(n));
    },
    [],
  );

  // 選択範囲の監視
  useEffect(() => {
    const onChange = () => {
      const body = bodyRef.current;
      const index = indexRef.current;
      const sc = scrollRef.current;
      const sel = window.getSelection();
      if (!body || !index || !sc || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setFloatPos(null);
        cbRef.current.onSelectionChange(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) {
        setFloatPos(null);
        cbRef.current.onSelectionChange(null);
        return;
      }
      // 全文は描画時に作った索引のものを使う（選択が変わるたびに全文を作り直さない）
      const text = index.text;
      const [start, end] = trimRange(
        text,
        index.offsetOf(range.startContainer, range.startOffset),
        index.offsetOf(range.endContainer, range.endOffset),
      );
      if (start >= end) {
        setFloatPos(null);
        cbRef.current.onSelectionChange(null);
        return;
      }
      const rects = range.getClientRects();
      const first = rects[0] ?? range.getBoundingClientRect();
      const last = rects[rects.length - 1] ?? first;
      const scRect = sc.getBoundingClientRect();
      setFloatPos(
        clampFloatPos(
          {
            top: first.top - scRect.top + sc.scrollTop,
            bottom: last.bottom - scRect.top + sc.scrollTop,
            left: last.right - scRect.left + sc.scrollLeft,
          },
          { scrollLeft: sc.scrollLeft, scrollTop: sc.scrollTop, clientWidth: sc.clientWidth, clientHeight: sc.clientHeight },
        ),
      );
      cbRef.current.onSelectionChange({ start, end, quote: text.slice(start, end) });
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    },
    [],
  );

  // PowerPoint・PDF・見出し目次: 画面の上 1/3 にある見出し・スライド・ページを「いまの位置」として示す
  // 1 フレーム 1 回に間引き、要素配列のキャッシュ＋二分探索で長大な文書でも負荷を抑える
  syncScrollRef.current = () => {
    const sc = scrollRef.current;
    if (!sc) return;
    const line = sc.getBoundingClientRect().top + sc.clientHeight / 3;
    if (toc.length > 0) {
      setCurrentHeading(Math.max(0, headingAtLine(line)));
      // PDF はいまのページも示す
      if (doc.kind !== "pdf") return;
    }
    const units = unitElsRef.current;
    if (units.length === 0) return;
    const idx = lastAtOrAbove(units.length, (i) => units[i].el.getBoundingClientRect().top, line);
    setCurrentSlide(idx >= 0 ? units[idx].no : units[0].no);
  };

  const onScroll = () => {
    if (toc.length === 0 && unitElsRef.current.length === 0) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      syncScrollRef.current();
    });
  };

  const goSlide = (no: number) => {
    const sc = scrollRef.current;
    const s = unitElsRef.current.find((u) => u.no === no)?.el;
    if (!sc || !s) return;
    sc.scrollTo({ top: sc.scrollTop + s.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12 });
  };

  /** 画面の上 1/3 にかかる最後の見出し（目次の項目番号。目次から移動した直後はその見出し）。見出しより前なら -1 */
  const headingAtLine = (line?: number): number => {
    if (jumpedRef.current !== null) return jumpedRef.current;
    const hs = headingElsRef.current;
    if (hs.length === 0) return -1;
    const y = line ?? (scrollRef.current ? scrollRef.current.getBoundingClientRect().top + scrollRef.current.clientHeight / 3 : null);
    if (y === null) return -1;
    return lastAtOrAbove(hs.length, (i) => topOf(hs[i]), y);
  };

  const goHeading = (i: number) => {
    const sc = scrollRef.current;
    const h = headingElsRef.current[i];
    if (!sc || !h) return;
    jumpedRef.current = i;
    setCurrentHeading(i);
    sc.scrollTo({ top: sc.scrollTop + topOf(h) - sc.getBoundingClientRect().top - 12 });
  };
  /** 利用者が自分でスクロールし始めたら、位置から求めるのに戻す */
  const releaseJump = () => {
    jumpedRef.current = null;
  };

  const toggleToc = () => {
    lsSet(LS_KEYS.tocOpen, tocOpen ? "0" : "1");
    setTocOpen(!tocOpen);
  };

  // いまの節が目次の見えないところにあれば、目次をスクロールして見せる
  useEffect(() => {
    // scrollIntoView は外側の要素までスクロールすることがあるので、目次だけを動かす
    const nav = tocNavRef.current;
    const item = nav?.querySelector<HTMLElement>(`[data-toc="${currentHeading}"]`);
    if (!nav || !item) return;
    const n = nav.getBoundingClientRect();
    const r = item.getBoundingClientRect();
    // 上に固定した見出し行（目次・ページ一覧）の下に見えるようにする
    const first = nav.firstElementChild;
    const header = first?.classList.contains("sticky") ? first.getBoundingClientRect().height : 0;
    if (r.top < n.top + header) nav.scrollTop -= n.top + header - r.top;
    else if (r.bottom > n.bottom) nav.scrollTop += r.bottom - n.bottom;
  }, [currentHeading, tocOpen]);

  const notesPerHeading = useMemo(
    () => notesPerEntry(toc, highlights.map((h) => h.start)),
    [toc, highlights],
  );

  /** PDF の左の一覧（ページと、そのページで始まる見出し）。スクロールのたびに振り分け直さない */
  const pagesWithHeadings = useMemo(() => tocByPage(pages, toc), [pages, toc]);

  const notesPerSlide = useMemo(() => {
    const units: { no: number; start: number; end: number }[] = slides.length > 0 ? slides : pages;
    const m = new Map<number, number>();
    for (const h of highlights) {
      const s = units.find((sp) => h.start >= sp.start && h.start < sp.end);
      if (s) m.set(s.no, (m.get(s.no) ?? 0) + 1);
    }
    return m;
  }, [highlights, slides, pages]);

  const isPdf = doc.kind === "pdf";
  const zoomPct = isPdf ? (prefs.pdfZoom === "fit" ? pdfFitPct : prefs.pdfZoom) : prefs.docZoom;
  const zoomSteps = isPdf ? PDF_ZOOM_STEPS : DOC_ZOOM_STEPS;
  const onZoomStep = (dir: -1 | 1) => {
    setFloatPos(null);
    const next = stepZoom(zoomPct, dir, zoomSteps);
    if (isPdf) prefs.setPdfZoom(next);
    else prefs.setDocZoom(next);
  };
  const onZoomReset = () => {
    setFloatPos(null);
    if (isPdf) prefs.setPdfZoom(100);
    else prefs.setDocZoom(100);
  };
  const onZoomFit = isPdf
    ? () => {
        setFloatPos(null);
        prefs.setPdfZoom("fit");
      }
    : undefined;
  const barStatus =
    doc.kind === "pdf" && pages.length > 0
      ? `p.${currentSlide} / ${pages.length}`
      : doc.kind === "pptx" && slides.length > 0
        ? `スライド ${currentSlide} / ${slides.length}`
        : toc[currentHeading]
          ? `§ ${toc[currentHeading].text}`
          : undefined;
  const bodyStyle: CSSProperties | undefined =
    doc.kind !== "pdf" ? ({ "--doc-zoom": String(prefs.docZoom / 100) } as CSSProperties) : undefined;

  const docxToggle =
    doc.kind === "docx" ? (
      <div className="flex items-center gap-1" role="group" aria-label="Word の表示">
        {(
          [
            ["layout", "紙面", "Word の書式・用紙余白どおりに表示"],
            ["simple", "簡易", "書式を省いて読みやすく表示"],
          ] as const
        ).map(([v, label, title]) => (
          <button
            key={v}
            type="button"
            className={`cursor-pointer px-1 ${docxView === v ? "bg-fg text-bg" : "hover:bg-line hover:text-fg"}`}
            title={title}
            aria-pressed={docxView === v}
            onClick={() => {
              lsSet(LS_KEYS.docxView, v);
              window.getSelection()?.removeAllRanges();
              setFloatPos(null);
              setDocxView(v);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    ) : undefined;

  const isPaperDesk = doc.kind === "docx" && docxView === "layout";

  const view = (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ViewerBar
        status={barStatus}
        extra={docxToggle}
        zoomPct={zoomPct}
        minPct={zoomSteps[0]}
        maxPct={zoomSteps[zoomSteps.length - 1]}
        isFit={isPdf ? prefs.pdfZoom === "fit" : undefined}
        onZoomOut={() => onZoomStep(-1)}
        onZoomIn={() => onZoomStep(1)}
        onZoomReset={onZoomReset}
        onZoomFit={onZoomFit}
        paperTone={prefs.paperTone}
        onToggleTone={prefs.togglePaperTone}
        toneTitle={
          doc.kind === "pdf" || (doc.kind === "pptx" && pptxView === "layout") || isPaperDesk
            ? "背景の明るさを切り替え（明 / 暗）"
            : "紙面の明るさを切り替え（明 / 暗）"
        }
      />
      <div
        ref={scrollRef}
        className={`relative min-h-0 flex-1 overflow-auto ${isPaperDesk ? "docx-desk" : "bg-paper"} ${prefs.paperTone === "dark" ? "paper-dark" : ""}`}
        onScroll={onScroll}
        onWheel={releaseJump}
        onPointerDown={releaseJump}
        onKeyDown={releaseJump}
      >
      {doc.kind === "markdown" && doc.encoding !== "UTF-8" && (
        <p className="mx-auto max-w-[820px] px-12 pt-3 text-xs text-ink-dim">文字コード: {doc.encoding} として表示しています</p>
      )}
      {doc.kind === "pdf" && doc.warnings.length > 0 && (
        <ul className="mx-auto max-w-[820px] list-disc px-12 pt-3 pl-17 text-xs text-ink-dim">
          {doc.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {doc.kind === "pptx" && doc.warnings.length > 0 && (
        <details className="mx-auto max-w-[820px] px-12 pt-3 text-xs text-ink-dim">
          <summary className="cursor-pointer">PowerPoint 変換情報 ・ 再現できなかった要素 {doc.warnings.length}件</summary>
          <ul className="mt-1 list-disc pl-5">
            {doc.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      {doc.kind === "docx" && (doc.warnings.length > 0 || Object.keys(doc.headingStyles).length > 0) && (
        <details className="mx-auto max-w-[820px] px-12 pt-3 text-xs text-ink-dim">
          <summary className="cursor-pointer">
            Word 変換情報
            {Object.keys(doc.headingStyles).length > 0 && ` ・ 見出しとして扱った独自スタイル ${Object.keys(doc.headingStyles).length}件`}
            {doc.warnings.length > 0 && ` ・ 再現できなかった要素 ${new Set(doc.warnings).size}件`}
          </summary>
          {Object.keys(doc.headingStyles).length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {Object.entries(doc.headingStyles).map(([name, lvl]) => (
                <li key={name}>
                  「{name}」→ 見出し{lvl}
                </li>
              ))}
            </ul>
          )}
          {doc.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {[...new Set(doc.warnings)].slice(0, 20).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <p className="mt-1">
            見出しが正しく表示されない場合は、資料フォルダの .document-memo-kakikomi.json に {'{ "docxHeadings": { "スタイル名": 1 } }'} の形で指定できます（0 で見出しにしない）。
          </p>
        </details>
      )}
      <div
        key={doc.kind}
        ref={bodyRef}
        className={`doc doc-${doc.kind}${doc.kind === "pptx" ? ` pptx-${pptxView}` : ""}${doc.kind === "docx" ? ` docx-${docxView}` : ""}`}
        data-zoomed={
          (doc.kind === "pptx" && pptxView === "layout" && prefs.docZoom !== 100) || (isPaperDesk && prefs.docZoom > 100)
            ? "1"
            : undefined
        }
        style={bodyStyle}
        {...(doc.kind !== "markdown" ? { dangerouslySetInnerHTML: { __html: doc.html } } : {})}
        onClick={(e) => {
          // リンク: 外部 URL はブラウザで開き、文書内リンク（脚注など）はスクロール
          const a = (e.target as Element).closest("a");
          if (a && bodyRef.current?.contains(a)) {
            e.preventDefault();
            const href = a.getAttribute("href") ?? "";
            if (/^https?:\/\//i.test(href)) void openUrl(href);
            else if (href.startsWith("#")) bodyRef.current.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView({ block: "center" });
            return;
          }
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          const off = indexRef.current?.offsetFromPoint(e.clientX, e.clientY) ?? null;
          if (off !== null) props.onClickOffset(off);
        }}
      >
        {doc.kind === "markdown" ? <Markdown content={doc.content} docPath={docPath} katex={katex} /> : undefined}
      </div>
      {floatPos && (
        <button
          className="btn absolute z-10 border border-fg bg-bg shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
          style={{ top: floatPos.top, left: floatPos.left }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onAddNote()}
        >
          + ノート (Ctrl+M)
        </button>
      )}
      </div>
    </div>
  );

  if (doc.kind === "pdf") {
    // 見出し（タグ付き PDF の構造かしおり）があれば、ページの下にそのページの見出しを並べて目次にする。
    // 開閉で本文（view）の位置が変わらないよう常に同じ形（一覧の欄＋本文）で返す
    const hasToc = toc.length > 0;
    const label = hasToc ? "ページ・目次" : "ページ";
    const pdfPane = !tocOpen ? (
      <button
        className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
        title={`${label}を開く`}
        onClick={toggleToc}
      >
        {label} »
      </button>
    ) : (
      <nav
        ref={tocNavRef}
        aria-label={hasToc ? "ページと見出しの目次" : "ページ一覧"}
        className={`${hasToc ? "w-52" : "w-24"} shrink-0 overflow-auto border-r border-line pb-1 text-xs`}
      >
        <div className="sticky top-0 z-10 flex items-center bg-bg px-2 py-0.5 text-dim">
          <span className="truncate">{label}</span>
          <button
            className="ml-auto shrink-0 px-1 hover:text-fg"
            title={`${label}を閉じる`}
            aria-label={`${label}を閉じる`}
            onClick={toggleToc}
          >
            «
          </button>
        </div>
        {pagesWithHeadings.map((p) => (
          <Fragment key={p.no}>
            <button
              className={`flex w-full gap-1 px-2 py-0.5 text-left hover:bg-line ${p.no === currentSlide ? "text-accent" : hasToc ? "text-dim" : ""}`}
              onClick={() => goSlide(p.no)}
            >
              <span>p.{p.no}</span>
              {notesPerSlide.get(p.no) ? <span className="ml-auto shrink-0 text-dim">({notesPerSlide.get(p.no)})</span> : null}
            </button>
            {p.entries.map((e) => (
              <button
                key={e.index}
                data-toc={e.index}
                className={`flex w-full gap-1 py-0.5 pr-2 text-left hover:bg-line ${e.index === currentHeading ? "text-accent" : e.depth === 0 ? "text-bright" : ""}`}
                style={{ paddingLeft: 20 + Math.min(e.depth, 4) * 12 }}
                title={e.text}
                onClick={() => goHeading(e.index)}
              >
                <span className="truncate">{e.text}</span>
                {notesPerHeading.get(e.index) ? <span className="ml-auto shrink-0 text-dim">({notesPerHeading.get(e.index)})</span> : null}
              </button>
            ))}
          </Fragment>
        ))}
      </nav>
    );
    return (
      <div className="flex h-full">
        {pdfPane}
        {view}
      </div>
    );
  }
  if (doc.kind === "docx" || doc.kind === "markdown") {
    // 目次の有無・開閉で本文（view）の位置が変わると React が本文を作り直し、テキスト索引が古い DOM を指してしまう。
    // 見出しが無くても常に同じ形（目次の欄＋本文）で返す
    const tocPane =
      toc.length === 0 ? null : !tocOpen ? (
        <button
          className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
          title="見出しの目次を開く"
          onClick={toggleToc}
        >
          目次 »
        </button>
      ) : (
        <nav ref={tocNavRef} aria-label="見出しの目次" className="w-52 shrink-0 overflow-auto border-r border-line pb-1 text-xs">
          <div className="sticky top-0 flex items-center bg-bg px-2 py-0.5 text-dim">
            <span>目次</span>
            <button className="ml-auto px-1 hover:text-fg" title="目次を閉じる" aria-label="目次を閉じる" onClick={toggleToc}>
              «
            </button>
          </div>
          {toc.map((e) => (
            <button
              key={e.index}
              data-toc={e.index}
              className={`flex w-full gap-1 py-0.5 pr-2 text-left hover:bg-line ${e.index === currentHeading ? "text-accent" : e.depth === 0 ? "text-bright" : ""}`}
              style={{ paddingLeft: 8 + Math.min(e.depth, 4) * 12 }}
              title={e.text}
              onClick={() => goHeading(e.index)}
            >
              <span className="truncate">{e.text}</span>
              {notesPerHeading.get(e.index) ? <span className="ml-auto shrink-0 text-dim">({notesPerHeading.get(e.index)})</span> : null}
            </button>
          ))}
        </nav>
      );
    return (
      <div className="flex h-full">
        {tocPane}
        {view}
      </div>
    );
  }
  if (doc.kind !== "pptx") return view;
  const pptxPane = !tocOpen ? (
    <button
      className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
      title="スライド一覧を開く"
      onClick={toggleToc}
    >
      スライド »
    </button>
  ) : (
    <nav aria-label="スライド一覧" className="w-52 shrink-0 overflow-auto border-r border-line pb-1 text-xs">
      <div className="sticky top-0 z-10 flex items-center gap-1 bg-bg px-2 py-0.5 text-dim">
        <div className="flex items-center gap-1" role="group" aria-label="スライドの表示">
          <span>表示:</span>
          {(
            [
              ["layout", "図", "スライドの見た目どおりに表示"],
              ["cards", "文字", "スライドの文字だけを上から並べて表示"],
            ] as const
          ).map(([v, label, title]) => (
            <button
              key={v}
              className={`px-1 ${pptxView === v ? "bg-fg text-bg" : "hover:text-fg"}`}
              title={title}
              aria-pressed={pptxView === v}
              onClick={() => {
                lsSet(LS_KEYS.pptxView, v);
                // 表示を変えると文字の位置が変わるので、選択と「ノート追加」ボタンを消す
                window.getSelection()?.removeAllRanges();
                setFloatPos(null);
                setPptxView(v);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button className="ml-auto shrink-0 px-1 hover:text-fg" title="スライド一覧を閉じる" aria-label="スライド一覧を閉じる" onClick={toggleToc}>
          «
        </button>
      </div>
      {slides.map((s) => (
        <button
          key={s.no}
          className={`flex w-full gap-1 px-2 py-0.5 text-left hover:bg-line ${s.no === currentSlide ? "text-accent" : ""}`}
          title={s.title || undefined}
          onClick={() => goSlide(s.no)}
        >
          <span className="w-6 shrink-0 text-right text-dim">{s.no}</span>
          <span className={`truncate ${s.hidden ? "text-dim" : ""}`}>
            {s.title || "（タイトルなし）"}
            {s.hidden && "（非表示）"}
          </span>
          {notesPerSlide.get(s.no) ? <span className="ml-auto shrink-0 text-dim">({notesPerSlide.get(s.no)})</span> : null}
        </button>
      ))}
    </nav>
  );
  return (
    <div className="flex h-full">
      {pptxPane}
      {view}
    </div>
  );
}
