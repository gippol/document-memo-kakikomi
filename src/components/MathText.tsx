import { Fragment, useEffect, useMemo, useState } from "react";
import type KatexModule from "katex";
import { splitMath, type MathPart } from "../lib/math";

type Katex = typeof KatexModule;

/** KaTeX（本体・CSS・フォント）は数式を含むコメントを出すときに初めて読み込む */
let loaded: Katex | null = null;
let loading: Promise<Katex> | null = null;
function loadKatex(): Promise<Katex> {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.css")]).then(([m]) => (loaded = m.default));
  // 読み込めなかったら次に出すときにやり直す
  loading.catch(() => (loading = null));
  return loading;
}

/**
 * コメントを出す。`$…$`・`$$…$$` の部分は KaTeX で数式にする（読み込むまでは元の文字）。
 * 書き間違いの数式は元の文字を赤で出し、マウスを乗せると理由が出る。
 */
export function MathText({ text }: { text: string }) {
  const parts = useMemo(() => splitMath(text), [text]);
  const needs = parts.some((p) => p.type === "math");
  const [katex, setKatex] = useState<Katex | null>(loaded);

  useEffect(() => {
    if (!needs || katex) return;
    let alive = true;
    loadKatex()
      .then((k) => alive && setKatex(k))
      .catch(() => {
        /* 読み込めなければ元の文字のまま */
      });
    return () => {
      alive = false;
    };
  }, [needs, katex]);

  return parts.map((p, i) =>
    p.type === "text" ? <Fragment key={i}>{p.text}</Fragment> : <MathPiece key={i} part={p} katex={katex} />,
  );
}

function MathPiece({ part, katex }: { part: Extract<MathPart, { type: "math" }>; katex: Katex | null }) {
  const html = useMemo(() => {
    if (!katex) return null;
    try {
      return {
        ok: katex.renderToString(part.tex, {
          displayMode: part.display,
          throwOnError: true,
          // \text{距離} のような日本語で警告を出さない
          strict: "ignore",
          // \href・\includegraphics などは使わせない（既定のまま）
          trust: false,
          // \rule などでとても大きなものを描かせない（単位は em）
          maxSize: 20,
        }),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [katex, part.tex, part.display]);

  if (!html) return <>{part.raw}</>;
  if ("error" in html) {
    return (
      <span className="math-error" title={`数式を表示できません: ${html.error}`}>
        {part.raw}
      </span>
    );
  }
  // KaTeX が作る HTML（trust: false なので、リンク・画像・スクリプトは入らない）
  return <span className={part.display ? "math-display" : undefined} dangerouslySetInnerHTML={{ __html: html.ok }} />;
}
