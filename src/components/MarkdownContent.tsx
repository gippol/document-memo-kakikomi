import { convertFileSrc } from "@tauri-apps/api/core";
import { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { renderKatex, type Katex } from "../lib/katex";
import { remarkMath } from "../lib/markdownMath";

/** hast の要素に元 Markdown の行番号を data-sl / data-el として付与する */
function rehypeSourceLines() {
  type HNode = {
    type: string;
    properties?: Record<string, unknown>;
    position?: { start: { line: number }; end: { line: number } };
    children?: HNode[];
  };
  const walk = (n: HNode) => {
    if (n.type === "element" && n.position) {
      n.properties = { ...n.properties, dataSl: n.position.start.line, dataEl: n.position.end.line };
    }
    n.children?.forEach(walk);
  };
  return (tree: HNode) => walk(tree);
}

/**
 * Markdown 内の相対画像パスを、資料フォルダからの相対パスへ解決する。
 * 絶対パス・ドライブレター・スキーム付き URL・`..` で資料フォルダ外へ出るパスは null を返す。
 */
export function resolveRelativeImage(docRelPath: string, src: string): string | null {
  const cleaned = src.trim().split(/[?#]/, 1)[0].replace(/\\/g, "/");
  if (!cleaned) return null;
  if (cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) {
    return null;
  }
  const parts = docRelPath.replace(/\\/g, "/").split("/");
  parts.pop();
  for (const rawSeg of cleaned.split("/")) {
    let seg: string;
    try {
      seg = decodeURIComponent(rawSeg);
    } catch {
      // ファイル名に生の "%" を含む場合（例: 売上100%.png）はそのまま扱う
      seg = rawSeg;
    }
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    // デコード後にパス区切りやドライブ指定が混入したものは拒否
    if (seg.includes("/") || seg.includes("\\") || /^[a-zA-Z]:/.test(seg)) return null;
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeSourceLines];

type MathElementProps = Record<string, unknown> & {
  className?: string;
  "data-math"?: string;
  "data-math-raw"?: string;
};

/** Markdown 本文中の数式要素（KaTeX は output: "html" を使い、TextIndex の重複テキストを防ぐ） */
function DocMath({
  tag,
  tex,
  raw,
  display,
  katex,
  className,
  rest,
}: {
  tag: "div" | "span";
  tex: string;
  raw: string;
  display: boolean;
  katex: Katex | null;
  className?: string;
  rest: Record<string, unknown>;
}) {
  const html = useMemo(() => (katex ? renderKatex(katex, tex, display, "html") : null), [katex, tex, display]);
  const Tag = tag;
  if (!html) {
    return (
      <Tag {...rest} className={className}>
        {raw}
      </Tag>
    );
  }
  if ("error" in html) {
    return (
      <Tag {...rest} className={className ? `${className} math-error` : "math-error"} title={`数式を表示できません: ${html.error}`}>
        {raw}
      </Tag>
    );
  }
  return <Tag {...rest} className={className} dangerouslySetInnerHTML={{ __html: html.ok }} />;
}

export const MarkdownContent = memo(function MarkdownContent({
  content,
  docPath,
  katex,
}: {
  content: string;
  docPath: string;
  katex: Katex | null;
}) {
  const components: Components = {
    // クリック処理は本文コンテナでまとめて行う
    a: ({ href, children, node: _node, ...rest }) => (
      <a {...rest} href={href} title={href}>
        {children}
      </a>
    ),
    img: ({ src, alt, node: _node, ...rest }) => {
      const s = typeof src === "string" ? src : "";
      // 外部の画像は読み込まない（資料を開いたことが外部に伝わるのを防ぐ）。クリックでブラウザで開く。
      // 目印の文字は CSS で表示し、アンカーの基準テキストには含めない
      if (/^https?:/i.test(s)) {
        return <a href={s} title={s} className="remote-img" data-label={`外部画像: ${alt || s}`} />;
      }
      if (!s) return <img {...rest} alt={alt} />;
      if (/^data:image\//i.test(s)) return <img {...rest} src={s} alt={alt} />;
      const rel = resolveRelativeImage(docPath, s);
      if (!rel) {
        return <span className="remote-img" title={s} data-label={`フォルダ外の画像: ${alt || s}`} />;
      }
      return <img {...rest} src={convertFileSrc(rel, "docasset")} alt={alt} />;
    },
    div: ({ node: _node, children, ...rawProps }) => {
      const { "data-math": tex, "data-math-raw": raw, className, ...rest } = rawProps as MathElementProps;
      if (typeof tex === "string") {
        return <DocMath tag="div" tex={tex} raw={typeof raw === "string" ? raw : `$$\n${tex}\n$$`} display katex={katex} className={className} rest={rest} />;
      }
      return (
        <div {...rest} className={className}>
          {children}
        </div>
      );
    },
    span: ({ node: _node, children, ...rawProps }) => {
      const { "data-math": tex, "data-math-raw": raw, className, ...rest } = rawProps as MathElementProps;
      if (typeof tex === "string") {
        const display = typeof className === "string" && className.split(/\s+/).includes("math-display");
        return (
          <DocMath
            tag="span"
            tex={tex}
            raw={typeof raw === "string" ? raw : display ? `$$${tex}$$` : `$${tex}$`}
            display={display}
            katex={katex}
            className={className}
            rest={rest}
          />
        );
      }
      return (
        <span {...rest} className={className}>
          {children}
        </span>
      );
    },
  };
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components}>
      {content}
    </ReactMarkdown>
  );
});
