import { useCallback, useState } from "react";
import { LS_KEYS, lsGet, lsSet } from "../lib/storage";
import { parseDocZoom, parsePaperTone, parsePdfZoom, type PaperTone, type PdfZoom } from "../lib/viewerPrefs";

export interface ViewerPrefs {
  paperTone: PaperTone;
  togglePaperTone(): void;
  docZoom: number;
  setDocZoom(pct: number): void;
  pdfZoom: PdfZoom;
  setPdfZoom(z: PdfZoom): void;
}

/** ビューアの表示設定（紙面の明暗・拡大率）を管理し localStorage に保存する */
export function useViewerPrefs(): ViewerPrefs {
  const [paperTone, setPaperToneState] = useState<PaperTone>(() => parsePaperTone(lsGet(LS_KEYS.paperTone)));
  const [docZoom, setDocZoomState] = useState<number>(() => parseDocZoom(lsGet(LS_KEYS.docZoom)));
  const [pdfZoom, setPdfZoomState] = useState<PdfZoom>(() => parsePdfZoom(lsGet(LS_KEYS.pdfZoom)));

  const togglePaperTone = useCallback(() => {
    setPaperToneState((prev) => {
      const next: PaperTone = prev === "dark" ? "light" : "dark";
      lsSet(LS_KEYS.paperTone, next);
      return next;
    });
  }, []);

  const setDocZoom = useCallback((pct: number) => {
    const next = parseDocZoom(String(pct));
    lsSet(LS_KEYS.docZoom, String(next));
    setDocZoomState(next);
  }, []);

  const setPdfZoom = useCallback((z: PdfZoom) => {
    const next = z === "fit" ? "fit" : parsePdfZoom(String(z));
    lsSet(LS_KEYS.pdfZoom, String(next));
    setPdfZoomState(next);
  }, []);

  return { paperTone, togglePaperTone, docZoom, setDocZoom, pdfZoom, setPdfZoom };
}
