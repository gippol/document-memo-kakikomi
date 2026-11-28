/**
 * コメントの中の数式（LaTeX）を探して、ふつうの文字と数式に分ける。
 * 保存するコメントは元の文字のまま。数式にするのは画面に出すときだけ（MathText）。
 *
 * 書き方（Pandoc の tex_math_dollars と同じ決まり）:
 * - `$…$`: 文の中の数式。開く `$` の直後と閉じる `$` の直前が空白なら数式にしない。
 *   閉じる `$` の直後が数字でも数式にしない（「$5 と $10」をお金のまま出すため）。改行はまたがない
 * - `$$…$$`: その数式だけを大きく 1 行で出す。改行をまたいでよい
 * - `\$`: いつでもただの `$`
 */
export type MathPart = { type: "text"; text: string } | { type: "math"; tex: string; display: boolean; raw: string };

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** from から探して、$$…$$ を閉じる `$$` の位置。無ければ -1 */
function displayEnd(s: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === "$" && s[j + 1] === "$") return j;
  }
  return -1;
}

/** from から探して、$…$ を閉じる `$` の位置。数式にならなければ -1 */
function inlineEnd(s: string, from: number): number {
  if (from >= s.length || isSpace(s[from])) return -1;
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") j++;
    else if (c === "\n") return -1;
    else if (c === "$") return isSpace(s[j - 1]) || isDigit(s[j + 1]) ? -1 : j;
  }
  return -1;
}

export function splitMath(s: string): MathPart[] {
  const parts: MathPart[] = [];
  let buf = "";
  const pushMath = (tex: string, display: boolean, raw: string) => {
    if (buf) parts.push({ type: "text", text: buf });
    buf = "";
    parts.push({ type: "math", tex, display, raw });
  };

  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "$") {
      buf += "$";
      i += 2;
      continue;
    }
    if (c === "$" && s[i + 1] === "$") {
      const end = displayEnd(s, i + 2);
      const tex = end < 0 ? "" : s.slice(i + 2, end);
      if (tex.trim()) {
        pushMath(tex.trim(), true, s.slice(i, end + 2));
        i = end + 2;
      } else {
        buf += "$$";
        i += 2;
      }
      continue;
    }
    if (c === "$") {
      const end = inlineEnd(s, i + 1);
      if (end > 0) {
        pushMath(s.slice(i + 1, end), false, s.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  if (buf) parts.push({ type: "text", text: buf });

  // $$…$$ は行として出すので、前後の改行 1 つは数式の行に含める（空行が増えないように）
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    if (p.type !== "math" || !p.display) continue;
    const prev = parts[k - 1];
    const next = parts[k + 1];
    if (prev?.type === "text") prev.text = prev.text.replace(/\r?\n$/, "");
    if (next?.type === "text") next.text = next.text.replace(/^\r?\n/, "");
  }
  return parts.filter((p) => p.type === "math" || p.text);
}

/** 数式を含むか */
export const hasMath = (s: string) => splitMath(s).some((p) => p.type === "math");
