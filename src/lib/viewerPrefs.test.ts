import { describe, expect, it } from "vitest";
import {
  clampFloatPos,
  DOC_ZOOM_STEPS,
  parseDocZoom,
  parsePaperTone,
  parsePdfZoom,
  PDF_BASE_SCALE,
  PDF_ZOOM_STEPS,
  pdfScaleOf,
  stepZoom,
} from "./viewerPrefs";

describe("viewerPrefs のパースと段階ズーム", () => {
  it("紙面トーン・文書ズーム・PDF ズームを安全にパースする", () => {
    expect(parsePaperTone(null)).toBe("light");
    expect(parsePaperTone("dark")).toBe("dark");
    expect(parsePaperTone("sepia")).toBe("light");

    expect(parseDocZoom(null)).toBe(100);
    expect(parseDocZoom("")).toBe(100);
    expect(parseDocZoom("   ")).toBe(100);
    expect(parseDocZoom("abc")).toBe(100);
    expect(parseDocZoom("125")).toBe(125);
    expect(parseDocZoom("10")).toBe(DOC_ZOOM_STEPS[0]);
    expect(parseDocZoom("500")).toBe(DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1]);

    expect(parsePdfZoom(null)).toBe("fit");
    expect(parsePdfZoom("fit")).toBe("fit");
    expect(parsePdfZoom("bad")).toBe("fit");
    expect(parsePdfZoom("150")).toBe(150);
    expect(parsePdfZoom("10")).toBe(PDF_ZOOM_STEPS[0]);
    expect(parsePdfZoom("999")).toBe(PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1]);
  });

  it("現在値（フィット中間値を含む）から 1 段階拡大・縮小できる", () => {
    expect(stepZoom(100, 1, DOC_ZOOM_STEPS)).toBe(110);
    expect(stepZoom(100, -1, DOC_ZOOM_STEPS)).toBe(90);
    expect(stepZoom(92, 1, PDF_ZOOM_STEPS)).toBe(100);
    expect(stepZoom(92, -1, PDF_ZOOM_STEPS)).toBe(90);
    expect(stepZoom(DOC_ZOOM_STEPS[0], -1, DOC_ZOOM_STEPS)).toBe(DOC_ZOOM_STEPS[0]);
    expect(stepZoom(DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1], 1, DOC_ZOOM_STEPS)).toBe(
      DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1],
    );
  });

  it("PDF の幅合わせと手動倍率のスケールを計算する", () => {
    const fit = pdfScaleOf("fit", 848, 48, 600);
    expect(fit.scale).toBeCloseTo(800 / 600, 4);
    expect(fit.pct).toBe(100);

    const manual = pdfScaleOf(150, 848, 48, 600);
    expect(manual.scale).toBeCloseTo(1.5 * PDF_BASE_SCALE, 4);
    expect(manual.pct).toBe(150);

    // 極端に狭い画面でも最小スケールを下回らない
    expect(pdfScaleOf("fit", 50, 48, 600).scale).toBe(0.4);
  });
});

describe("clampFloatPos", () => {
  const vp = { scrollLeft: 0, scrollTop: 0, clientWidth: 600, clientHeight: 400 };
  const btn = { width: 156, height: 28 };

  it("通常は選択範囲の直下に配置する", () => {
    expect(clampFloatPos({ top: 100, bottom: 120, left: 200 }, vp, btn)).toEqual({ top: 126, left: 200 });
  });

  it("左右の端や横スクロール時に表示領域内へクランプする", () => {
    expect(clampFloatPos({ top: 100, bottom: 120, left: 580 }, vp, btn).left).toBe(600 - 156 - 8);
    expect(clampFloatPos({ top: 100, bottom: 120, left: -20 }, vp, btn).left).toBe(8);
    const scrolled = { ...vp, scrollLeft: 300 };
    expect(clampFloatPos({ top: 100, bottom: 120, left: 280 }, scrolled, btn).left).toBe(308);
    expect(clampFloatPos({ top: 100, bottom: 120, left: 900 }, scrolled, btn).left).toBe(300 + 600 - 156 - 8);
  });

  it("下端で見切れるときは選択範囲の上へ折り返す", () => {
    expect(clampFloatPos({ top: 360, bottom: 380, left: 100 }, vp, btn)).toEqual({ top: 360 - 28 - 6, left: 100 });
  });

  it("上下どちらにも収まらない巨大選択では下端付近に収める", () => {
    expect(clampFloatPos({ top: 0, bottom: 500, left: 100 }, vp, btn)).toEqual({ top: 400 - 28 - 8, left: 100 });
  });
});
