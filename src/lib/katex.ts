import { useEffect, useState } from "react";
import type KatexModule from "katex";

export type Katex = typeof KatexModule;

export type KatexResult = { ok: string } | { error: string };

/** KaTeX（本体・CSS・フォント）は数式を出すときに初めて読み込む */
let loaded: Katex | null = null;
let loading: Promise<Katex> | null = null;

export function loadKatex(): Promise<Katex> {
  if (loaded) return Promise.resolve(loaded);
  if (!loading) {
    const p = Promise.all([import("katex"), import("katex/dist/katex.css")]).then(([m]) => (loaded = m.default));
    // 読み込めなかったら次に出すときにやり直す
    p.catch(() => {
      if (loading === p) loading = null;
    });
    loading = p;
  }
  return loading;
}

/** テスト用: モジュールキャッシュを未読込状態に戻す（isolate: false でも未読込→読込の経路を毎回検証する） */
export function resetKatexForTest() {
  loaded = null;
  loading = null;
}

/** needed が true のときだけ KaTeX を読み込み、読み込み済みのモジュールを返す */
export function useKatex(needed: boolean): Katex | null {
  const [katex, setKatex] = useState<Katex | null>(loaded);
  const current = katex ?? loaded;

  useEffect(() => {
    if (!needed || current) return;
    let alive = true;
    loadKatex()
      .then((k) => {
        if (alive) setKatex(k);
      })
      .catch(() => {
        /* 読み込めなければ元の文字のまま */
      });
    return () => {
      alive = false;
    };
  }, [needed, current]);

  return needed ? current : null;
}

/**
 * LaTeX 文字列を KaTeX の HTML に変換する。
 * 資料の本文では TextIndex が視覚 DOM と一致するよう output: "html" を使う（MathML の重複テキストを出さない）。
 */
export function renderKatex(
  katex: Katex,
  tex: string,
  display: boolean,
  output: "html" | "htmlAndMathml" = "htmlAndMathml",
): KatexResult {
  try {
    return {
      ok: katex.renderToString(tex, {
        displayMode: display,
        output,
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
}
