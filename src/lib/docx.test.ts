// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  PageBreak,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  VerticalMergeType,
  WidthType,
} from "docx";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { createAnchor, resolveAnchor, type TextAnchor } from "./anchor";
import { containerText, locateInHtml, rangeFromOffsets } from "./dom";
import { docxToHtml, sha256Hex } from "./docx";

async function buildDocx(opts: { preface?: string; created?: Date } = {}): Promise<ArrayBuffer> {
  const children = [
    new Paragraph({ text: "システム仕様概要", heading: HeadingLevel.HEADING_1 }),
    ...(opts.preface ? [new Paragraph(opts.preface)] : []),
    new Paragraph({
      children: [new TextRun("システム全体の概要として、"), new TextRun({ text: "ここが重要な仕様です", bold: true }), new TextRun("、実装時は注意してください。")],
    }),
    new Paragraph({ text: "認証モジュールの設計", heading: HeadingLevel.HEADING_2 }),
    new Paragraph("JWTを用いたセキュアなトークン認証を採用する。"),
    new Table({
      rows: [
        new TableRow({ children: [new TableCell({ children: [new Paragraph("項目")] }), new TableCell({ children: [new Paragraph("内容")] })] }),
        new TableRow({ children: [new TableCell({ children: [new Paragraph("有効期限")] }), new TableCell({ children: [new Paragraph("1 時間")] })] }),
      ],
    }),
  ];
  const doc = new Document({
    creator: "test",
    ...(opts.created ? { lastModifiedBy: opts.created.toISOString() } : {}),
    sections: [{ children }],
  });
  const buf = await Packer.toBuffer(doc);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function render(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.replaceChildren(root);
  return root;
}

describe("docxToHtml", () => {
  it("見出し・段落・太字・表を HTML にし、段落番号を振る", async () => {
    const { html } = await docxToHtml(await buildDocx());
    expect(html).toContain("<h1");
    expect(html).toContain("<h2");
    expect(html).toContain("<strong>ここが重要な仕様です</strong>");
    expect(html).toContain("<table>");
    expect(html).toMatch(/data-para="1"/);
  });

  it("内容が同じなら、保存し直してファイルのバイト列が変わってもハッシュは同じ", async () => {
    const a = await buildDocx({ created: new Date("2026-01-01") });
    const b = await buildDocx({ created: new Date("2026-06-01") });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    const ha = await sha256Hex((await docxToHtml(a)).text);
    const hb = await sha256Hex((await docxToHtml(b)).text);
    expect(ha).toBe(hb);
  });

  it("前に段落を挿入しても、ノートが位置を追従する", async () => {
    const v1 = render((await docxToHtml(await buildDocx())).html);
    const t1 = containerText(v1);
    const quote = "ここが重要な仕様です";
    const s = t1.indexOf(quote);
    const anchor = createAnchor(t1, s, s + quote.length, "v1");

    const v2 = render((await docxToHtml(await buildDocx({ preface: "前書きを追加しました。会議の前に一読してください。" }))).html);
    const t2 = containerText(v2);
    const r = resolveAnchor(t2, anchor);
    expect(r.status).toBe("moved");
    expect(t2.slice(r.start, r.end)).toBe(quote);
  });

  it("位置を段落番号と直前の見出しで返す", async () => {
    const root = render((await docxToHtml(await buildDocx())).html);
    const text = containerText(root);
    const s = text.indexOf("JWT");
    const loc = locateInHtml(root, rangeFromOffsets(root, s, s + 3)!);
    expect(loc.heading).toBe("認証モジュールの設計");
    expect(loc.paragraph).toBe(4);
  });
});

/** 社内テンプレート風の独自スタイルを持つ資料 */
async function buildCustomStyled(): Promise<ArrayBuffer> {
  const doc = new Document({
    styles: {
      paragraphStyles: [
        // アウトラインレベル 0（= 見出し1相当）を自分で持つ
        { id: "CorpH1", name: "社内見出し大", run: { bold: true, size: 36 }, paragraph: { outlineLevel: 0 } },
        // アウトラインレベルを基準スタイルから引き継ぐ
        { id: "CorpH1Red", name: "社内見出し大（赤）", basedOn: "CorpH1", run: { color: "C00000" } },
        { id: "CorpH2", name: "社内見出し中", run: { bold: true, size: 28 }, paragraph: { outlineLevel: 1 } },
        // 見た目だけの太字スタイル（アウトラインレベルなし）
        { id: "BigBold", name: "大きい太字", run: { bold: true, size: 32 } },
      ],
    },
    sections: [
      {
        children: [
          new Paragraph({ text: "概要", style: "CorpH1" }),
          new Paragraph("本文その1"),
          new Paragraph({ text: "注意事項", style: "CorpH1Red" }),
          new Paragraph({ text: "詳細", style: "CorpH2" }),
          new Paragraph({ text: "補足", style: "BigBold" }),
          new Paragraph("本文その2"),
        ],
      },
    ],
  });
  const buf = await Packer.toBuffer(doc);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** html 内でテキストが指定タグとして出力されているか（例: tagOf(html, "概要") === "h1"） */
function tagOf(html: string, text: string): string | undefined {
  const root = document.createElement("div");
  root.innerHTML = html;
  return Array.from(root.querySelectorAll("*")).find((el) => el.textContent === text && el.children.length === 0)?.localName;
}

describe("独自の見出しスタイル", () => {
  it("アウトラインレベルから自動で見出しにする（基準スタイルからの引き継ぎも含む）", async () => {
    const r = await docxToHtml(await buildCustomStyled());
    expect(tagOf(r.html, "概要")).toBe("h1");
    expect(tagOf(r.html, "注意事項")).toBe("h1");
    expect(tagOf(r.html, "詳細")).toBe("h2");
    expect(tagOf(r.html, "補足")).toBe("p");
    expect(r.headingStyles).toEqual({ 社内見出し大: 1, "社内見出し大（赤）": 1, 社内見出し中: 2 });
  });

  it("設定で見出しを指定・解除できる（0 は見出しにしない）", async () => {
    const r = await docxToHtml(await buildCustomStyled(), { 大きい太字: 3, 社内見出し中: 0 });
    expect(tagOf(r.html, "補足")).toBe("h3");
    expect(tagOf(r.html, "詳細")).toBe("p");
    expect(r.headingStyles).toEqual({ 社内見出し大: 1, "社内見出し大（赤）": 1, 大きい太字: 3 });
  });

  it("見出し設定を変えても本文のハッシュは変わらない（ノートが旧版扱いにならない）", async () => {
    const data = await buildCustomStyled();
    const a = await docxToHtml(data);
    const b = await docxToHtml(data, { 大きい太字: 3 });
    expect(a.html).not.toBe(b.html);
    expect(await sha256Hex(a.text)).toBe(await sha256Hex(b.text));
  });
});

describe("OOXML 紙面レイアウト・書式・要素の再現", () => {
  it("サンプル資料 samples/定例会議資料.docx の旧レンダラ互換ハッシュ・アンカーと完全一致する", async () => {
    const samplePath = path.resolve(import.meta.dirname, "../../samples/定例会議資料.docx");
    const buf = readFileSync(samplePath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    // mammoth 時代に samples/定例会議資料.docx に対して生成されたアンカーのスナップショット
    // （samples/**/*.notes.json は .gitignore 対象のためテスト内に期待値を持つ）
    const expectedAnchor: TextAnchor = {
      type: "text",
      quote: "定例会議資料",
      prefix: "第3回 ",
      suffix: "日時: 2026年11月20日 10:00〜11:00 / 場所",
      start: 4,
      end: 10,
      paragraph: 1,
      heading: "第3回 定例会議資料",
      sourceSha256: "d250079d2f7d5d6d036357ab696b40fdbc40331ff79adc0aca04a3eef1560434",
    };

    const res = await docxToHtml(ab);
    const hash = await sha256Hex(res.text);
    expect(hash).toBe(expectedAnchor.sourceSha256);

    const root = render(res.html);
    const resolved = resolveAnchor(containerText(root), expectedAnchor);
    expect(resolved.status).toBe("ok");
    expect(containerText(root).slice(resolved.start, resolved.end)).toBe("定例会議資料");
    // 紙面セクションとリストマーカー属性が付与されている
    expect(root.querySelector("section.docx-page")).not.toBeNull();
    expect(root.querySelector('li[data-marker="•"]')).not.toBeNull();
    expect(root.querySelector('li[data-marker="1."]')).not.toBeNull();
  });

  it("文字色・サイズ・蛍光ペン・下線・揃え・改ページ・ヘッダー/フッター（DOM テキスト非混入）を再現する", async () => {
    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              size: { width: 11906, height: 16838 },
              margin: { top: 1440, right: 1200, bottom: 1440, left: 1200 },
            },
          },
          headers: { default: new Header({ children: [new Paragraph("社外秘ヘッダー")] }) },
          footers: { default: new Footer({ children: [new Paragraph("フッター文字列")] }) },
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                new TextRun({ text: "赤い大文字", color: "C00000", size: 32, highlight: "yellow", underline: { type: UnderlineType.DOUBLE } }),
              ],
            }),
            new Paragraph({ children: [new PageBreak()] }),
            new Paragraph("2ページ目の本文"),
          ],
        },
      ],
    });
    const buf = await Packer.toBuffer(doc);
    const res = await docxToHtml(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    const root = render(res.html);

    const page = root.querySelector<HTMLElement>("section.docx-page")!;
    const sheet = page.querySelector<HTMLElement>(".docx-sheet")!;
    expect(page.getAttribute("style")).toContain("--pw:595.3");
    expect(page.getAttribute("style")).toContain("--pml:60");
    // ヘッダー・フッターは data 属性に入り、DOM 本文テキストには混ざらない
    expect(sheet.dataset.hdr).toBe("社外秘ヘッダー");
    expect(sheet.dataset.ftr).toBe("フッター文字列");
    expect(res.text).not.toContain("社外秘ヘッダー");
    expect(res.text).not.toContain("フッター文字列");
    expect(res.text).toBe("赤い大文字2ページ目の本文");

    const p = root.querySelector("p[data-al='center']")!;
    expect(p).not.toBeNull();
    const span = p.querySelector("span[data-u='double']")!;
    expect(span.getAttribute("style")).toContain("--c:#c00000");
    expect(span.getAttribute("style")).toContain("--fs:16");
    expect(span.getAttribute("style")).toContain("--rbg:#ffff00");
    expect(root.querySelector(".docx-pb")).not.toBeNull();
  });

  it("表の結合セル（colspan/rowspan）・背景色・罫線・縦位置を再現する", async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: [
                new TableRow({
                  children: [
                    new TableCell({
                      columnSpan: 2,
                      shading: { type: ShadingType.CLEAR, fill: "4472C4" },
                      borders: { bottom: { style: BorderStyle.DOUBLE, size: 12, color: "222222" } },
                      children: [new Paragraph({ children: [new TextRun({ text: "見出し結合", color: "FFFFFF", bold: true })] })],
                    }),
                  ],
                }),
                new TableRow({
                  children: [
                    new TableCell({
                      verticalMerge: VerticalMergeType.RESTART,
                      verticalAlign: VerticalAlign.CENTER,
                      children: [new Paragraph("縦結合")],
                    }),
                    new TableCell({ children: [new Paragraph("上段")] }),
                  ],
                }),
                new TableRow({
                  children: [
                    new TableCell({ verticalMerge: VerticalMergeType.CONTINUE, children: [new Paragraph("")] }),
                    new TableCell({ children: [new Paragraph("下段")] }),
                  ],
                }),
              ],
            }),
          ],
        },
      ],
    });
    const buf = await Packer.toBuffer(doc);
    const res = await docxToHtml(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    const root = render(res.html);

    const headerCell = root.querySelector<HTMLElement>("td[colspan='2']")!;
    expect(headerCell).not.toBeNull();
    expect(headerCell.getAttribute("style")).toContain("--cbg:#4472c4");
    expect(headerCell.getAttribute("style")).toContain("--bb:max(3px, calc(1.5 * var(--pt))) double #222222");

    const vMerged = root.querySelector<HTMLElement>("td[rowspan='2']")!;
    expect(vMerged).not.toBeNull();
    expect(vMerged.dataset.va).toBe("center");
    expect(vMerged.textContent).toBe("縦結合");
  });

  it("DrawingML テキストボックス・変更履歴（w:ins/w:del）・SDT・画像・安全でないリンクを正しく扱う", async () => {
    const zip = new JSZip();
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
    const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
    const WPS = 'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';
    const PIC = 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document ${W} ${R} ${WP} ${A} ${WPS} ${PIC}>
        <w:body>
          <w:sdt><w:sdtContent><w:p><w:r><w:t>SDT内の文字</w:t></w:r></w:p></w:sdtContent></w:sdt>
          <w:p>
            <w:r><w:t>通常</w:t></w:r>
            <w:ins><w:r><w:t>追加</w:t></w:r></w:ins>
            <w:del><w:r><w:delText>削除済み</w:delText></w:r></w:del>
            <w:hyperlink r:id="rBad"><w:r><w:t>危険リンク</w:t></w:r></w:hyperlink>
            <w:hyperlink r:id="rOk"><w:r><w:t>安全リンク</w:t></w:r></w:hyperlink>
          </w:p>
          <w:p>
            <w:r>
              <w:drawing>
                <wp:inline>
                  <wp:extent cx="2540000" cy="635000"/>
                  <wp:docPr id="1" name="Box1"/>
                  <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
                    <wps:wsp>
                      <wps:spPr>
                        <a:prstGeom prst="roundRect"/>
                        <a:solidFill><a:srgbClr val="EBF1DE"/></a:solidFill>
                        <a:ln w="12700"><a:solidFill><a:srgbClr val="4F6228"/></a:solidFill></a:ln>
                      </wps:spPr>
                      <wps:txbx><w:txbxContent><w:p><w:r><w:t>図形内の重要メモ</w:t></w:r></w:p></w:txbxContent></wps:txbx>
                    </wps:wsp>
                  </a:graphicData></a:graphic>
                </wp:inline>
              </w:drawing>
            </w:r>
          </w:p>
          <w:p>
            <w:r>
              <w:drawing>
                <wp:inline>
                  <wp:extent cx="1270000" cy="635000"/>
                  <wp:docPr id="2" name="Img1"/>
                  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                    <pic:pic>
                      <pic:blipFill><a:blip r:embed="rImg1"/></pic:blipFill>
                    </pic:pic>
                  </a:graphicData></a:graphic>
                </wp:inline>
              </w:drawing>
            </w:r>
          </w:p>
        </w:body>
      </w:document>`,
    );
    zip.file(
      "word/_rels/document.xml.rels",
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
        <Relationship Id="rOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
        <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pixel.png"/>
      </Relationships>`,
    );
    // 1x1 透明 PNG
    zip.file("word/media/pixel.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

    const ab = await zip.generateAsync({ type: "arraybuffer" });
    const res = await docxToHtml(ab);
    const root = render(res.html);

    expect(res.text).toContain("SDT内の文字");
    expect(res.text).toContain("通常追加");
    expect(res.text).not.toContain("削除済み");
    expect(res.text).toContain("図形内の重要メモ");

    // 危険な javascript: リンクは <a> にせずテキストだけ残す
    expect(root.querySelector('a[href*="javascript"]')).toBeNull();
    expect(root.querySelector('a[href="https://example.com"]')?.textContent).toBe("安全リンク");

    // テキストボックス図形は <p> の外に押し出され、周囲に空の <p> を作らない
    const shape = root.querySelector<HTMLElement>(".w-shape[data-geo='roundRect']")!;
    expect(shape).not.toBeNull();
    expect(shape.parentElement?.localName).not.toBe("p");
    expect(Array.from(root.querySelectorAll("p")).every((p) => p.textContent !== "" || p.querySelector("img"))).toBe(true);
    expect(shape.getAttribute("style")).toContain("--fill:#ebf1de");
    expect(shape.getAttribute("style")).toContain("--ln:#4f6228");

    // 画像（blob URL または data URL で読み込まれ、viewKey では zip パスに正規化される）
    const img = root.querySelector<HTMLImageElement>(".w-img img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toMatch(/^(blob:|data:image\/png;base64,)/);
    if (res.urls.length > 0) expect(res.viewKey).toContain("zip:word/media/pixel.png");
  });

  it("表スタイルの優先順（Normal より firstRow を優先）・多列 vMerge・ネストした fldChar を正しく扱う", async () => {
    const zip = new JSZip();
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    zip.file(
      "word/styles.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:styles ${W}>
        <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
          <w:name w:val="Normal"/>
          <w:rPr><w:color w:val="111111"/></w:rPr>
        </w:style>
        <w:style w:type="table" w:styleId="BlueHeaderTable">
          <w:name w:val="Blue Header Table"/>
          <w:tblStylePr w:type="firstRow">
            <w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr>
            <w:tcPr><w:shd w:val="clear" w:fill="2E74B5"/></w:tcPr>
          </w:tblStylePr>
        </w:style>
      </w:styles>`,
    );
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document ${W}>
        <w:body>
          <w:tbl>
            <w:tblPr>
              <w:tblStyle w:val="BlueHeaderTable"/>
              <w:tblLook w:firstRow="1" w:noHBand="1" w:noVBand="1"/>
            </w:tblPr>
            <w:tr>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>白文字ヘッダー</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>右列</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
              <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
              <w:tc><w:p><w:r><w:t>下段</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
          <w:p>
            <w:r><w:fldChar w:fldCharType="begin"/></w:r>
            <w:r><w:instrText> TOC \\o "1-3" </w:instrText></w:r>
            <w:r><w:fldChar w:fldCharType="separate"/></w:r>
            <w:r><w:fldChar w:fldCharType="begin"/></w:r>
            <w:r><w:instrText> HYPERLINK "https://example.com/nested" </w:instrText></w:r>
            <w:r><w:fldChar w:fldCharType="separate"/></w:r>
            <w:r><w:t>ネストリンク</w:t></w:r>
            <w:r><w:rPr><w:b/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>
            <w:r><w:fldChar w:fldCharType="end"/></w:r>
          </w:p>
        </w:body>
      </w:document>`,
    );

    const ab = await zip.generateAsync({ type: "arraybuffer" });
    const res = await docxToHtml(ab);
    const root = render(res.html);

    // firstRow の白文字・太字が Normal の #111111 に上書きされないこと
    const hdrCell = root.querySelector<HTMLElement>("td[colspan='2']")!;
    expect(hdrCell.getAttribute("rowspan")).toBe("2");
    expect(hdrCell.getAttribute("style")).toContain("--cbg:#2e74b5");
    const hdrP = hdrCell.querySelector("p")!;
    expect(hdrP.getAttribute("style")).toContain("--c:#ffffff");
    expect(hdrP.getAttribute("style")).toContain("--fw:700");

    // ネストしたフィールド内の HYPERLINK が正しく <a> になり、end ランの <strong> で二重ラップされないこと
    const link = root.querySelector<HTMLAnchorElement>('a[href="https://example.com/nested"]')!;
    expect(link).not.toBeNull();
    expect(link.textContent).toBe("ネストリンク");
    expect(link.parentElement?.localName).toBe("p");
  });
});
