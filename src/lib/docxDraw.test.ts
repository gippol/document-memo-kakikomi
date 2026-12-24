// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  borderCss,
  paraCssVars,
  parseBorder,
  parseParaProps,
  parseRunProps,
  parseSection,
  parseWordTheme,
  resolveShading,
  resolveThemeColor,
  runCssVars,
  sectionCssVars,
} from "./docxDraw";
import { formatCounter, WordNumbering } from "./docxNumbering";
import { WordStyles } from "./docxStyles";

function xml(s: string): Element {
  return new DOMParser().parseFromString(s, "application/xml").documentElement;
}

const THEME_XML = `
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont>
        <a:latin typeface="Calibri Light"/>
        <a:ea typeface=""/>
        <a:font script="Jpan" typeface="游ゴシック Light"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface="游明朝"/>
      </a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`;

describe("parseWordTheme / 色・網掛け", () => {
  it("テーマの色と日本語フォントを読み、tint/shade を計算する", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    expect(wt.fonts.majorLatin).toBe("Calibri Light");
    expect(wt.fonts.majorEa).toBe("游ゴシック Light");
    expect(wt.fonts.minorEa).toBe("游明朝");

    expect(resolveThemeColor("accent1", null, null, wt)).toBe("#4472c4");
    expect(resolveThemeColor("text1", null, null, wt)).toBe("#000000");
    // tint=80 (約 50% 白寄せ) は元色より明るくなる
    expect(resolveThemeColor("accent1", "80", null, wt)).toBe("#a1b8e1");
    // shade=80 (約 50% 黒寄せ) は元色より暗くなる
    expect(resolveThemeColor("accent1", null, "80", wt)).toBe("#223962");
  });

  it("w:shd の単色・テーマ色・pct 網掛けを解決する", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    expect(resolveShading(xml(`<w:shd ${W} w:val="clear" w:fill="D9E1F2"/>`), wt)).toBe("#d9e1f2");
    expect(resolveShading(xml(`<w:shd ${W} w:val="clear" w:fill="auto" w:themeFill="accent1" w:themeFillTint="33"/>`), wt)).toBe("#dae3f3");
    expect(resolveShading(xml(`<w:shd ${W} w:val="nil"/>`), wt)).toBeNull();
    expect(resolveShading(xml(`<w:shd ${W} w:val="pct20" w:color="000000" w:fill="auto"/>`), wt)).toBe("#cccccc");
  });
});

describe("文字・段落書式と罫線", () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  it("rPr のフォント・大きさ・色・蛍光ペン・下線・文字間隔を CSS 変数にする", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const rPr = xml(`
      <w:rPr ${W}>
        <w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/>
        <w:sz w:val="24"/>
        <w:color w:val="auto" w:themeColor="accent2"/>
        <w:highlight w:val="yellow"/>
        <w:u w:val="double" w:color="C00000"/>
        <w:spacing w:val="20"/>
      </w:rPr>
    `);
    const r = parseRunProps(rPr, wt);
    expect(r.size).toBe(12);
    expect(r.color).toBe("#ed7d31");
    expect(r.bg).toBe("#ffff00");
    expect(r.font).toContain('"Calibri"');
    expect(r.font).toContain('"游明朝"');
    expect(r.charSpacing).toBe(1);

    const css = runCssVars(r);
    expect(css.style).toContain("--fs:12");
    expect(css.style).toContain("--c:#ed7d31");
    expect(css.style).toContain("--rbg:#ffff00");
    expect(css.style).toContain("--uc:#c00000");
    expect(css.style).toContain("--ls:1");
    expect(css.attrs).toContain('data-u="double"');
  });

  it("pPr の揃え・インデント・行間・段落罫線を CSS 変数にする", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const pPr = xml(`
      <w:pPr ${W}>
        <w:jc w:val="both"/>
        <w:ind w:left="420" w:right="200" w:firstLine="210"/>
        <w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/>
        <w:pBdr>
          <w:bottom w:val="single" w:sz="12" w:color="4472C4"/>
        </w:pBdr>
      </w:pPr>
    `);
    const p = parseParaProps(pPr, wt);
    const css = paraCssVars(p);
    expect(css.attrs).toContain('data-al="justify"');
    expect(css.style).toContain("--ml:21");
    expect(css.style).toContain("--mr:10");
    expect(css.style).toContain("--ti:10.5");
    expect(css.style).toContain("--mt:12");
    expect(css.style).toContain("--mb:6");
    expect(css.style).toContain("--bb:max(1px, calc(1.5 * var(--pt))) solid #4472c4");
  });

  it("w:val='none' の罫線は明示的に none を返す", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const b = parseBorder(xml(`<w:top ${W} w:val="none"/>`), wt);
    expect(borderCss(b)).toBe("none");
  });

  it("日本語 Word の文字単位インデント（*Chars）・行単位間隔（*Lines）を pt に換算する", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const p = parseParaProps(
      xml(`
        <w:pPr ${W}>
          <w:ind w:leftChars="200" w:firstLineChars="100"/>
          <w:spacing w:beforeLines="50" w:afterLines="100"/>
        </w:pPr>
      `),
      wt,
    );
    expect(p.indentLeft).toBeCloseTo(21, 5);
    expect(p.firstLine).toBeCloseTo(10.5, 5);
    expect(p.spaceBefore).toBeCloseTo(6, 5);
    expect(p.spaceAfter).toBeCloseTo(12, 5);
  });
});

describe("WordStyles（basedOn 継承・表スタイル）", () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  it("docDefaults → 基準スタイル → 派生スタイルの順に継承する", () => {
    const wt = parseWordTheme(xml(THEME_XML));
    const styles = new WordStyles(
      xml(`
        <w:styles ${W}>
          <w:docDefaults>
            <w:rPrDefault><w:rPr><w:sz w:val="21"/></w:rPr></w:rPrDefault>
            <w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault>
          </w:docDefaults>
          <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
            <w:name w:val="Normal"/>
            <w:rPr><w:color w:val="111111"/></w:rPr>
          </w:style>
          <w:style w:type="paragraph" w:styleId="NoteBox">
            <w:name w:val="注記"/>
            <w:basedOn w:val="Normal"/>
            <w:pPr><w:shd w:val="clear" w:fill="F2F2F2"/></w:pPr>
            <w:rPr><w:b/></w:rPr>
          </w:style>
          <w:style w:type="paragraph" w:styleId="WarnBox">
            <w:name w:val="警告"/>
            <w:basedOn w:val="NoteBox"/>
            <w:rPr><w:color w:val="C00000"/></w:rPr>
          </w:style>
        </w:styles>
      `),
      wt,
    );
    const warn = styles.paraStyle("WarnBox");
    expect(warn.spaceAfter).toBe(8);
    expect(warn.bg).toBe("#f2f2f2");
    expect(warn.run?.size).toBe(10.5);
    expect(warn.run?.bold).toBe(true);
    expect(warn.run?.color).toBe("#c00000");
  });
});

describe("WordNumbering（箇条書き・多階層番号・和文番号）", () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  it("多階層番号と下位リセット、記号の正規化を行う", () => {
    const num = new WordNumbering(
      xml(`
        <w:numbering ${W}>
          <w:abstractNum w:abstractNumId="1">
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
            <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2)"/></w:lvl>
          </w:abstractNum>
          <w:abstractNum w:abstractNumId="2">
            <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/></w:lvl>
          </w:abstractNum>
          <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
          <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
        </w:numbering>
      `),
    );

    expect(num.next("10", 0)?.marker).toBe("1.");
    expect(num.next("10", 1)?.marker).toBe("(a)");
    expect(num.next("10", 1)?.marker).toBe("(b)");
    expect(num.next("10", 0)?.marker).toBe("2.");
    // 下位レベルがリセットされている
    expect(num.next("10", 1)?.marker).toBe("(a)");
    // Wingdings 系の私用領域記号は通常の箇条書き記号に正規化される
    expect(num.next("20", 0)?.marker).toBe("•");
  });

  it("ローマ数字・丸数字・漢数字・アイウエオを整形する", () => {
    expect(formatCounter(4, "upperRoman")).toBe("IV");
    expect(formatCounter(3, "decimalEnclosedCircle")).toBe("③");
    expect(formatCounter(12, "japaneseCounting")).toBe("十二");
    expect(formatCounter(2, "aiueoFullWidth")).toBe("イ");
  });
});

describe("parseSection（ページサイズ・余白・段組み）", () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  it("横向き A4 と余白・2 段組みを pt に変換する", () => {
    const sec = parseSection(
      xml(`
        <w:sectPr ${W}>
          <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
          <w:pgMar w:top="1000" w:right="1200" w:bottom="1000" w:left="1200"/>
          <w:cols w:num="2" w:space="420"/>
        </w:sectPr>
      `),
    );
    expect(sec.width).toBeCloseTo(841.9, 1);
    expect(sec.height).toBeCloseTo(595.3, 1);
    expect(sec.marginLeft).toBe(60);
    expect(sec.cols).toBe(2);
    expect(sectionCssVars(sec)).toContain("--pw:841.9");
    expect(sectionCssVars(sec)).toContain("--cols:2");
  });
});
