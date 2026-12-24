import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import { usePdfPages } from "../hooks/usePdfPages";
import type { ViewerPrefs } from "../hooks/useViewerPrefs";
import { trimRange, type AnchorLocation } from "../lib/anchor";
import type { TextDoc } from "../lib/document";
import { headingElements, headingSpans, linesOfRange, locateInHtml, pageSpans, slideSpans, TextIndex, type PageSpan, type SlideSpan } from "../lib/dom";
import { useKatex } from "../lib/katex";
import { hasMarkdownMath } from "../lib/markdownMath";
import { NOTE_KINDS, type NoteKind } from "../lib/noteMeta";
import type { HeadingSpan, PlaceOption } from "../lib/place";
import { LS_KEYS, lsGet, lsSet } from "../lib/storage";
import { lastAtOrAbove, notesPerEntry, tocByPage, tocEntries, topOf, type TocEntry } from "../lib/toc";
import { clampFloatPos, DOC_ZOOM_STEPS, PDF_ZOOM_STEPS, pdfScaleOf, stepZoom } from "../lib/viewerPrefs";
import { MarkdownContent, resolveRelativeImage } from "./MarkdownContent";
import { ViewerBar } from "./ViewerBar";
import { ViewerNotices } from "./ViewerNotices";
import { ViewerSideNav } from "./ViewerSideNav";

export { resolveRelativeImage };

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

  usePdfPages(doc, docKey, scrollRef, bodyRef);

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

  const onChangePptxView = (v: "layout" | "cards") => {
    lsSet(LS_KEYS.pptxView, v);
    // 表示を変えると文字の位置が変わるので、選択と「ノート追加」ボタンを消す
    window.getSelection()?.removeAllRanges();
    setFloatPos(null);
    setPptxView(v);
  };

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

  // 開閉・目次の有無で本文（view）の位置が変わると React が本文を作り直し、テキスト索引が古い DOM を指してしまう。
  // どの形式でも常に同じ形（サイドナビ＋本文）で返す
  return (
    <div className="flex h-full">
      <ViewerSideNav
        docKind={doc.kind}
        open={tocOpen}
        onToggle={toggleToc}
        toc={toc}
        pagesWithHeadings={pagesWithHeadings}
        slides={slides}
        currentSlide={currentSlide}
        currentHeading={currentHeading}
        notesPerHeading={notesPerHeading}
        notesPerSlide={notesPerSlide}
        onGoSlide={goSlide}
        onGoHeading={goHeading}
        pptxView={pptxView}
        onChangePptxView={onChangePptxView}
      />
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
          <ViewerNotices doc={doc} />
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
            {doc.kind === "markdown" ? <MarkdownContent content={doc.content} docPath={docPath} katex={katex} /> : undefined}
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
    </div>
  );
}
