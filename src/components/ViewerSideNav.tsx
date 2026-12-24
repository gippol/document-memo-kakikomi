import { Fragment, useEffect, useRef } from "react";
import type { TextDoc } from "../lib/document";
import type { SlideSpan } from "../lib/dom";
import type { PageWithHeadings, TocEntry } from "../lib/toc";

interface Props {
  docKind: TextDoc["kind"];
  open: boolean;
  onToggle(): void;
  toc: TocEntry[];
  pagesWithHeadings: PageWithHeadings[];
  slides: SlideSpan[];
  currentSlide: number;
  currentHeading: number;
  notesPerHeading: Map<number, number>;
  notesPerSlide: Map<number, number>;
  onGoSlide(no: number): void;
  onGoHeading(index: number): void;
  pptxView: "layout" | "cards";
  onChangePptxView(view: "layout" | "cards"): void;
}

/** ビューア左側のナビゲーション欄（PDF ページ・目次 / Word・Markdown 目次 / PowerPoint スライド一覧） */
export function ViewerSideNav({
  docKind,
  open,
  onToggle,
  toc,
  pagesWithHeadings,
  slides,
  currentSlide,
  currentHeading,
  notesPerHeading,
  notesPerSlide,
  onGoSlide,
  onGoHeading,
  pptxView,
  onChangePptxView,
}: Props) {
  const tocNavRef = useRef<HTMLElement>(null);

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
  }, [currentHeading, open]);

  if (docKind === "pdf") {
    const hasToc = toc.length > 0;
    const label = hasToc ? "ページ・目次" : "ページ";
    if (!open) {
      return (
        <button
          className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
          title={`${label}を開く`}
          onClick={onToggle}
        >
          {label} »
        </button>
      );
    }
    return (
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
            onClick={onToggle}
          >
            «
          </button>
        </div>
        {pagesWithHeadings.map((p) => (
          <Fragment key={p.no}>
            <button
              className={`flex w-full gap-1 px-2 py-0.5 text-left hover:bg-line ${p.no === currentSlide ? "text-accent" : hasToc ? "text-dim" : ""}`}
              onClick={() => onGoSlide(p.no)}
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
                onClick={() => onGoHeading(e.index)}
              >
                <span className="truncate">{e.text}</span>
                {notesPerHeading.get(e.index) ? <span className="ml-auto shrink-0 text-dim">({notesPerHeading.get(e.index)})</span> : null}
              </button>
            ))}
          </Fragment>
        ))}
      </nav>
    );
  }

  if (docKind === "docx" || docKind === "markdown") {
    if (toc.length === 0) return null;
    if (!open) {
      return (
        <button
          className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
          title="見出しの目次を開く"
          onClick={onToggle}
        >
          目次 »
        </button>
      );
    }
    return (
      <nav ref={tocNavRef} aria-label="見出しの目次" className="w-52 shrink-0 overflow-auto border-r border-line pb-1 text-xs">
        <div className="sticky top-0 flex items-center bg-bg px-2 py-0.5 text-dim">
          <span>目次</span>
          <button className="ml-auto px-1 hover:text-fg" title="目次を閉じる" aria-label="目次を閉じる" onClick={onToggle}>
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
            onClick={() => onGoHeading(e.index)}
          >
            <span className="truncate">{e.text}</span>
            {notesPerHeading.get(e.index) ? <span className="ml-auto shrink-0 text-dim">({notesPerHeading.get(e.index)})</span> : null}
          </button>
        ))}
      </nav>
    );
  }

  if (docKind !== "pptx") return null;
  if (!open) {
    return (
      <button
        className="w-6 shrink-0 border-r border-line py-2 text-xs text-dim hover:bg-line hover:text-fg [writing-mode:vertical-rl]"
        title="スライド一覧を開く"
        onClick={onToggle}
      >
        スライド »
      </button>
    );
  }
  return (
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
              onClick={() => onChangePptxView(v)}
            >
              {label}
            </button>
          ))}
        </div>
        <button className="ml-auto shrink-0 px-1 hover:text-fg" title="スライド一覧を閉じる" aria-label="スライド一覧を閉じる" onClick={onToggle}>
          «
        </button>
      </div>
      {slides.map((s) => (
        <button
          key={s.no}
          className={`flex w-full gap-1 px-2 py-0.5 text-left hover:bg-line ${s.no === currentSlide ? "text-accent" : ""}`}
          title={s.title || undefined}
          onClick={() => onGoSlide(s.no)}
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
}
