// @vitest-environment jsdom
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { OoxmlPackage, parseXml, resolvePart, rid } from "./ooxml";

describe("ooxml ヘルパー", () => {
  it("resolvePart は相対パス・親参照・ルートパスを解決する", () => {
    expect(resolvePart("word/document.xml", "styles.xml")).toBe("word/styles.xml");
    expect(resolvePart("ppt/slides/slide1.xml", "../media/image1.png")).toBe("ppt/media/image1.png");
    expect(resolvePart("word/document.xml", "/word/theme/theme1.xml")).toBe("word/theme/theme1.xml");
    expect(resolvePart("", "word/document.xml")).toBe("word/document.xml");
  });

  it("parseXml は壊れた XML に対して null を返す", () => {
    expect(parseXml("<root><ok/></root>")?.localName).toBe("root");
    expect(parseXml("<root><broken></root>")).toBeNull();
  });

  it("rid は名前空間・r: 接頭辞を読み取り、空属性は null を返す", () => {
    const doc = new DOMParser().parseFromString(
      '<x xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><a r:id="rId1"/><b r:id=""/><c/></x>',
      "application/xml",
    );
    const [a, b, c] = Array.from(doc.documentElement.children);
    expect(rid(a, "id")).toBe("rId1");
    expect(rid(b, "id")).toBeNull();
    expect(rid(c, "id")).toBeNull();
    expect(rid(undefined, "id")).toBeNull();
  });

  it("OoxmlPackage は内部リレーションを解決し外部リンクを relTarget / relOfType から除外する", async () => {
    const zip = new JSZip();
    zip.file(
      "word/_rels/document.xml.rels",
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="https://evil.example/h.xml" TargetMode="External"/>
      </Relationships>`,
    );
    const pkg = new OoxmlPackage(zip);

    expect(await pkg.relOfType("word/document.xml", "/styles")).toBe("word/styles.xml");
    expect(await pkg.relOfType("word/document.xml", "/header")).toBeNull();
    expect(await pkg.relTarget("word/document.xml", "rId1")).toBe("word/styles.xml");
    expect(await pkg.relTarget("word/document.xml", "rId2")).toBeNull();
    expect(await pkg.relTarget("word/document.xml", "rId3")).toBeNull();
    expect(await pkg.relTarget("word/document.xml", null)).toBeNull();

    const rels = await pkg.rels("word/document.xml");
    expect(rels.get("rId2")).toEqual({
      type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
      target: "https://example.com",
      external: true,
    });
  });
});
