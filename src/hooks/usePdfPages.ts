import { useEffect, type RefObject } from "react";
import type { TextDoc } from "../lib/document";

/**
 * PDF のページ画像を表示欄とその上下 1 画面分だけ遅延描画する。
 * 一度に 1 ページずつ、表示欄の中心に近いページから描く。未描画ページは CSS（::before）で読み込み表示を出す。
 */
export function usePdfPages(
  doc: TextDoc,
  docKey: string,
  scrollRef: RefObject<HTMLDivElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
) {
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
  }, [doc, docKey, scrollRef, bodyRef]);
}
