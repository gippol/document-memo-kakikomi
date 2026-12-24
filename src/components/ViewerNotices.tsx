import type { TextDoc } from "../lib/document";

/** ビューア上部に出す文字コード・変換情報の注意書き */
export function ViewerNotices({ doc }: { doc: TextDoc }) {
  if (doc.kind === "markdown" && doc.encoding !== "UTF-8") {
    return <p className="mx-auto max-w-[820px] px-12 pt-3 text-xs text-ink-dim">文字コード: {doc.encoding} として表示しています</p>;
  }
  if (doc.kind === "pdf" && doc.warnings.length > 0) {
    return (
      <ul className="mx-auto max-w-[820px] list-disc px-12 pt-3 pl-17 text-xs text-ink-dim">
        {doc.warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    );
  }
  if (doc.kind === "pptx" && doc.warnings.length > 0) {
    return (
      <details className="mx-auto max-w-[820px] px-12 pt-3 text-xs text-ink-dim">
        <summary className="cursor-pointer">PowerPoint 変換情報 ・ 再現できなかった要素 {doc.warnings.length}件</summary>
        <ul className="mt-1 list-disc pl-5">
          {doc.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </details>
    );
  }
  if (doc.kind === "docx" && (doc.warnings.length > 0 || Object.keys(doc.headingStyles).length > 0)) {
    return (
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
    );
  }
  return null;
}
