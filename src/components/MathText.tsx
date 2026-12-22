import { Fragment, useMemo } from "react";
import { renderKatex, useKatex, type Katex } from "../lib/katex";
import { splitMath, type MathPart } from "../lib/math";

/**
 * コメントを出す。`$…$`・`$$…$$` の部分は KaTeX で数式にする（読み込むまでは元の文字）。
 * 書き間違いの数式は元の文字を赤で出し、マウスを乗せると理由が出る。
 * inline: true のときは `$$…$$` も 1 行に収まるインライン数式として描く（ボード・台帳・検索結果の一覧行用）。
 */
export function MathText({ text, inline = false }: { text: string; inline?: boolean }) {
  const parts = useMemo(() => splitMath(text), [text]);
  const needs = parts.some((p) => p.type === "math");
  const katex = useKatex(needs);

  return parts.map((p, i) =>
    p.type === "text" ? <Fragment key={i}>{p.text}</Fragment> : <MathPiece key={i} part={p} katex={katex} inline={inline} />,
  );
}

function MathPiece({ part, katex, inline }: { part: Extract<MathPart, { type: "math" }>; katex: Katex | null; inline: boolean }) {
  const display = part.display && !inline;
  const html = useMemo(() => (katex ? renderKatex(katex, part.tex, display) : null), [katex, part.tex, display]);

  if (!html) return <>{part.raw}</>;
  if ("error" in html) {
    return (
      <span className="math-error" title={`数式を表示できません: ${html.error}`}>
        {part.raw}
      </span>
    );
  }
  // KaTeX が作る HTML（trust: false なので、リンク・画像・スクリプトは入らない）
  return <span className={display ? "math-display" : undefined} dangerouslySetInnerHTML={{ __html: html.ok }} />;
}
