import { hasMath } from "./math";

/**
 * Markdown（react-markdown / remark）で LaTeX 数式（`$…$`・`$$…$$`・```` ```math ````）を扱うプラグイン。
 *
 * - メモ側（src/lib/math.ts）と同じ Pandoc `tex_math_dollars` の決まりで解析する（お金の `$5 と $10` は数式にしない）
 * - micromark のトークナイザ段階で数式を切り出すため、数式内の `_`・`*`・`\\` が Markdown の装飾・エスケープで壊れず、
 *   インラインコード・コードブロック内の `$` は数式にならない。元 Markdown の行番号（position）もそのまま保たれる
 * - 生成する hast 要素は `<div class="math-display" data-math="..." data-math-raw="...">` または
 *   `<span class="math-inline|math-display" data-math="..." data-math-raw="...">` で、
 *   表示側（Viewer.tsx）が KaTeX で描画する
 */

type Code = number | null;
type State = (code: Code) => State | undefined;

interface Token {
  type: string;
  start: { line: number; column: number; offset: number };
  end: { line: number; column: number; offset: number };
}

interface Effects {
  enter(type: string): Token;
  exit(type: string): Token;
  consume(code: Code): void;
  check(construct: Construct, ok: State, nok: State): State;
  attempt(construct: Construct, ok: State, nok: State): State;
}

interface TokenizeContext {
  previous: Code;
  interrupt?: boolean;
  events: [string, Token, unknown][];
  parser: { lazy: Record<number, boolean> };
  now(): { line: number; column: number; offset: number };
}

interface Construct {
  name?: string;
  concrete?: boolean;
  partial?: boolean;
  previous?(this: TokenizeContext, code: Code): boolean;
  tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State;
}

interface MdastNode {
  type: string;
  value?: string;
  lang?: string | null;
  position?: unknown;
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
  };
  children?: MdastNode[];
}

interface CompileContext {
  stack: MdastNode[];
  enter(node: MdastNode, token: Token): void;
  exit(token: Token): void;
  sliceSerialize(token: Token): string;
}

const DOLLAR = 36;
const BACKSLASH = 92;

/** micromark の改行コード（CR: -5, LF: -4, CRLF: -3） */
const isEol = (code: Code): boolean => code !== null && code < -2;
/** micromark の空白（tab: -2, virtualSpace: -1, space: 32） */
const isMdSpace = (code: Code): boolean => code === -2 || code === -1 || code === 32;
/** Unicode を含む空白（全角スペースなども含め math.ts と合わせる） */
const isSpace = (code: Code): boolean => isMdSpace(code) || (code !== null && code >= 0 && /\s/.test(String.fromCharCode(code)));
const isDigit = (code: Code): boolean => code !== null && code >= 48 && code <= 57;

/** ブロック継続が lazy でないか（引用 `>` の中など）を確認する部分トークナイザ */
const nonLazyContinuation: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const start: State = (code) => {
      if (code === null) return nok(code);
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      return (next) => (this.parser.lazy[this.now().line] ? nok(next) : ok(next));
    };
    return start;
  },
};

/** 連続する Markdown 空白を `whitespace` トークンとして消費する */
function consumeSpaces(effects: Effects, next: State): State {
  const start: State = (code) => {
    if (!isMdSpace(code)) return next(code);
    effects.enter("whitespace");
    return more(code);
  };
  const more: State = (code) => {
    if (isMdSpace(code)) {
      effects.consume(code);
      return more;
    }
    effects.exit("whitespace");
    return next(code);
  };
  return start;
}

/** ブロック数式（`$$…$$`）。複数行ブロックと 1 行ブロックの両方に対応し、閉じ `$$` が無ければ文字のままにする */
const mathFlowConstruct: Construct = {
  name: "mathFlow",
  concrete: true,
  tokenize(effects, ok, nok) {
    let hasNonSpace = false;

    const closeLine: Construct = {
      partial: true,
      tokenize(eff, cOk, cNok) {
        let dollars = 0;
        const start: State = (code) => {
          eff.enter("lineEnding");
          eff.consume(code);
          eff.exit("lineEnding");
          return consumeSpaces(eff, beforeSeq);
        };
        const beforeSeq: State = (code) => {
          if (code !== DOLLAR) return cNok(code);
          eff.enter("mathFlowFence");
          return seq(code);
        };
        const seq: State = (code) => {
          if (code === DOLLAR) {
            dollars++;
            eff.consume(code);
            return seq;
          }
          if (dollars !== 2) return cNok(code);
          eff.exit("mathFlowFence");
          return consumeSpaces(eff, afterSeq)(code);
        };
        const afterSeq: State = (code) => (code === null || isEol(code) ? cOk(code) : cNok(code));
        return start;
      },
    };

    const inlineClose: Construct = {
      partial: true,
      tokenize(eff, cOk, cNok) {
        const first: State = (code) => {
          if (code !== DOLLAR) return cNok(code);
          eff.enter("mathFlowFence");
          eff.consume(code);
          return second;
        };
        const second: State = (code) => {
          if (code !== DOLLAR) return cNok(code);
          eff.consume(code);
          eff.exit("mathFlowFence");
          return consumeSpaces(eff, trailing);
        };
        const trailing: State = (code) => (code === null || isEol(code) ? cOk(code) : cNok(code));
        return first;
      },
    };

    const start: State = (code) => {
      if (code !== DOLLAR) return nok(code);
      effects.enter("mathFlow");
      effects.enter("mathFlowFence");
      effects.consume(code);
      return openSecond;
    };

    const openSecond: State = (code) => {
      if (code !== DOLLAR) return nok(code);
      effects.consume(code);
      effects.exit("mathFlowFence");
      return afterOpen;
    };

    const afterOpen: State = (code) => {
      // $$$ 以上はブロック数式の開始にしない
      if (code === DOLLAR) return nok(code);
      return consumeSpaces(effects, afterOpenSpaces)(code);
    };

    const afterOpenSpaces: State = (code) => {
      if (code === null) return nok(code);
      if (isEol(code)) {
        // 引用直後に空行なしで続く `$$` は 1 行目で引用を打ち切り、引用外でブロック数式として再解析させる
        if (this.interrupt && this.parser.lazy[this.now().line]) {
          effects.exit("mathFlow");
          return ok(code);
        }
        return effects.check(nonLazyContinuation, atFencedBreak, nok)(code);
      }
      // 開始 `$$` と同じ行に数式が続く形（`$$E=mc^2$$` や `$$\begin{aligned}...\end{aligned}$$`）
      return inlineStart(code);
    };

    // --- 複数行フェンス形式（$$\n...\n$$） ---
    const atFencedBreak: State = (code) => effects.attempt(closeLine, finish, fencedContentLine)(code);

    const fencedContentLine: State = (code) => {
      effects.enter("mathFlowLineEnding");
      effects.consume(code);
      effects.exit("mathFlowLineEnding");
      return fencedLineStart;
    };

    const fencedLineStart: State = (code) => {
      if (code === null) return nok(code);
      if (isEol(code)) return effects.check(nonLazyContinuation, atFencedBreak, nok)(code);
      effects.enter("mathFlowValue");
      return fencedLineBody(code);
    };

    const fencedLineBody: State = (code) => {
      if (code === null) {
        effects.exit("mathFlowValue");
        return nok(code);
      }
      if (isEol(code)) {
        effects.exit("mathFlowValue");
        return effects.check(nonLazyContinuation, atFencedBreak, nok)(code);
      }
      if (!isSpace(code)) hasNonSpace = true;
      effects.consume(code);
      return fencedLineBody;
    };

    // --- 開始行に式が続く形式（$$E=mc^2$$ / $$\begin{aligned}...\end{aligned}$$） ---
    const inlineStart: State = (code) => {
      if (code === null) return nok(code);
      if (isEol(code)) return effects.check(nonLazyContinuation, inlineBreak, nok)(code);
      if (code === DOLLAR) return effects.attempt(inlineClose, finish, inlineDollarFallback)(code);
      effects.enter("mathFlowValue");
      return inlineBody(code);
    };

    const inlineBody: State = (code) => {
      if (code === null) {
        effects.exit("mathFlowValue");
        return nok(code);
      }
      if (isEol(code)) {
        effects.exit("mathFlowValue");
        return effects.check(nonLazyContinuation, inlineBreak, nok)(code);
      }
      if (code === BACKSLASH) {
        hasNonSpace = true;
        effects.consume(code);
        return inlineEscape;
      }
      if (code === DOLLAR) {
        effects.exit("mathFlowValue");
        return effects.attempt(inlineClose, finish, inlineDollarFallback)(code);
      }
      if (!isSpace(code)) hasNonSpace = true;
      effects.consume(code);
      return inlineBody;
    };

    const inlineEscape: State = (code) => {
      if (code === null) {
        effects.exit("mathFlowValue");
        return nok(code);
      }
      if (isEol(code)) {
        effects.exit("mathFlowValue");
        return effects.check(nonLazyContinuation, inlineBreak, nok)(code);
      }
      effects.consume(code);
      return inlineBody;
    };

    const inlineDollarFallback: State = (code) => {
      // `$$` の後ろに同じ行のテキストが続く（例: `$$a$$ と $$b$$`）場合はブロックにせずインライン側へ委ねる
      effects.enter("mathFlowValue");
      effects.consume(code);
      return (next) => {
        if (next === DOLLAR) {
          effects.exit("mathFlowValue");
          return nok(next);
        }
        hasNonSpace = true;
        return inlineBody(next);
      };
    };

    const inlineBreak: State = (code) => {
      effects.enter("mathFlowLineEnding");
      effects.consume(code);
      effects.exit("mathFlowLineEnding");
      return inlineStart;
    };

    const finish: State = (code) => {
      if (!hasNonSpace) return nok(code);
      effects.exit("mathFlow");
      return ok(code);
    };

    return start;
  },
};

/** 直前のトークンが非エスケープの `$` でないこと（未閉じ `$$` の 2 文字目から誤って始まらないようにする） */
function canStartMath(this: TokenizeContext, code: Code): boolean {
  if (code !== DOLLAR) return true;
  const last = this.events[this.events.length - 1]?.[1].type;
  return last === "characterEscape" || last === "mathTextInline" || last === "mathTextDisplay";
}

/** 段落内のディスプレイ数式（`$$…$$`）。改行をまたいでよい */
const mathTextDisplayConstruct: Construct = {
  name: "mathTextDisplay",
  previous: canStartMath,
  tokenize(effects, ok, nok) {
    let hasNonSpace = false;

    const closeDouble: Construct = {
      partial: true,
      tokenize(eff, cOk, cNok) {
        return (code) => {
          if (code !== DOLLAR) return cNok(code);
          eff.enter("mathTextFence");
          eff.consume(code);
          return (next) => {
            if (next !== DOLLAR) return cNok(next);
            eff.consume(next);
            eff.exit("mathTextFence");
            return cOk;
          };
        };
      },
    };

    const start: State = (code) => {
      if (code !== DOLLAR) return nok(code);
      effects.enter("mathTextDisplay");
      effects.enter("mathTextFence");
      effects.consume(code);
      return openSecond;
    };

    const openSecond: State = (code) => {
      if (code !== DOLLAR) return nok(code);
      effects.consume(code);
      effects.exit("mathTextFence");
      return bodyStart;
    };

    const bodyStart: State = (code) => {
      if (code === null) return nok(code);
      if (code === DOLLAR) return effects.attempt(closeDouble, finish, singleDollar)(code);
      if (isEol(code)) {
        effects.enter("mathTextLineEnding");
        effects.consume(code);
        effects.exit("mathTextLineEnding");
        return bodyStart;
      }
      effects.enter("mathTextValue");
      return body(code);
    };

    const body: State = (code) => {
      if (code === null) {
        effects.exit("mathTextValue");
        return nok(code);
      }
      if (isEol(code)) {
        effects.exit("mathTextValue");
        effects.enter("mathTextLineEnding");
        effects.consume(code);
        effects.exit("mathTextLineEnding");
        return bodyStart;
      }
      if (code === BACKSLASH) {
        hasNonSpace = true;
        effects.consume(code);
        return escape;
      }
      if (code === DOLLAR) {
        effects.exit("mathTextValue");
        return effects.attempt(closeDouble, finish, singleDollar)(code);
      }
      if (!isSpace(code)) hasNonSpace = true;
      effects.consume(code);
      return body;
    };

    const escape: State = (code) => {
      if (code === null) {
        effects.exit("mathTextValue");
        return nok(code);
      }
      if (isEol(code)) {
        effects.exit("mathTextValue");
        effects.enter("mathTextLineEnding");
        effects.consume(code);
        effects.exit("mathTextLineEnding");
        return bodyStart;
      }
      effects.consume(code);
      return body;
    };

    const singleDollar: State = (code) => {
      hasNonSpace = true;
      effects.enter("mathTextValue");
      effects.consume(code);
      return body;
    };

    const finish: State = (code) => {
      if (!hasNonSpace) return nok(code);
      effects.exit("mathTextDisplay");
      return ok(code);
    };

    return start;
  },
};

/**
 * インライン数式（`$…$`）。Pandoc の tex_math_dollars（src/lib/math.ts）と同じ決まり:
 * - 開く `$` の直後・閉じる `$` の直前が空白なら数式にしない
 * - 閉じる `$` の直後が数字なら数式にしない（`$5 と $10`・`$x$5` を数式にしない）
 * - 改行はまたがない
 */
const mathTextInlineConstruct: Construct = {
  name: "mathTextInline",
  previous: canStartMath,
  tokenize(effects, ok, nok) {
    let lastWasSpace = false;

    const start: State = (code) => {
      if (code !== DOLLAR) return nok(code);
      effects.enter("mathTextInline");
      effects.enter("mathTextFence");
      effects.consume(code);
      effects.exit("mathTextFence");
      return afterOpen;
    };

    const afterOpen: State = (code) => {
      if (code === null || code === DOLLAR || isEol(code) || isSpace(code)) return nok(code);
      effects.enter("mathTextValue");
      return body(code);
    };

    const body: State = (code) => {
      if (code === null || isEol(code)) {
        effects.exit("mathTextValue");
        return nok(code);
      }
      if (code === BACKSLASH) {
        lastWasSpace = false;
        effects.consume(code);
        return escape;
      }
      if (code === DOLLAR) {
        effects.exit("mathTextValue");
        if (lastWasSpace) return nok(code);
        effects.enter("mathTextFence");
        effects.consume(code);
        effects.exit("mathTextFence");
        return afterClose;
      }
      lastWasSpace = isSpace(code);
      effects.consume(code);
      return body;
    };

    const escape: State = (code) => {
      if (code === null || isEol(code)) {
        effects.exit("mathTextValue");
        return nok(code);
      }
      lastWasSpace = isSpace(code);
      effects.consume(code);
      return body;
    };

    const afterClose: State = (code) => {
      if (isDigit(code)) return nok(code);
      effects.exit("mathTextInline");
      return ok(code);
    };

    return start;
  },
};

function makeMathNode(type: "math" | "inlineMath", display: boolean, tex: string, raw: string, position?: unknown): MdastNode {
  return {
    type,
    value: tex,
    position,
    data: {
      hName: type === "math" ? "div" : "span",
      hProperties: {
        className: [display ? "math-display" : "math-inline"],
        "data-math": tex,
        "data-math-raw": raw,
      },
    },
  };
}

function finalizeMathNode(ctx: CompileContext, token: Token, display: boolean, block: boolean) {
  const node = ctx.stack[ctx.stack.length - 1];
  const raw = ctx.sliceSerialize(token);
  const tex = display ? (node.value ?? "").trim() : (node.value ?? "");
  node.value = tex;
  node.data = {
    hName: block ? "div" : "span",
    hProperties: {
      className: [display ? "math-display" : "math-inline"],
      "data-math": tex,
      "data-math-raw": raw,
    },
  };
  ctx.exit(token);
}

const mathSyntaxExtension = {
  flow: { [DOLLAR]: mathFlowConstruct },
  text: { [DOLLAR]: [mathTextDisplayConstruct, mathTextInlineConstruct] },
};

const mathFromMarkdownExtension = {
  enter: {
    mathFlow(this: CompileContext, token: Token) {
      this.enter({ type: "math", value: "" }, token);
    },
    mathTextDisplay(this: CompileContext, token: Token) {
      this.enter({ type: "inlineMath", value: "" }, token);
    },
    mathTextInline(this: CompileContext, token: Token) {
      this.enter({ type: "inlineMath", value: "" }, token);
    },
  },
  exit: {
    mathFlowValue(this: CompileContext, token: Token) {
      const node = this.stack[this.stack.length - 1];
      node.value = (node.value ?? "") + this.sliceSerialize(token);
    },
    mathFlowLineEnding(this: CompileContext) {
      const node = this.stack[this.stack.length - 1];
      node.value = (node.value ?? "") + "\n";
    },
    mathFlow(this: CompileContext, token: Token) {
      finalizeMathNode(this, token, true, true);
    },
    mathTextValue(this: CompileContext, token: Token) {
      const node = this.stack[this.stack.length - 1];
      node.value = (node.value ?? "") + this.sliceSerialize(token);
    },
    mathTextLineEnding(this: CompileContext) {
      const node = this.stack[this.stack.length - 1];
      node.value = (node.value ?? "") + "\n";
    },
    mathTextDisplay(this: CompileContext, token: Token) {
      finalizeMathNode(this, token, true, false);
    },
    mathTextInline(this: CompileContext, token: Token) {
      finalizeMathNode(this, token, false, false);
    },
  },
};

/** ```` ```math ```` フェンスコードブロックも数式ブロックとして描画する（GitHub・Obsidian と同じ記法） */
function convertMathCodeBlocks(tree: MdastNode) {
  const walk = (node: MdastNode) => {
    if (!node.children) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child.type === "code" && child.lang?.toLowerCase() === "math" && child.value?.trim()) {
        const tex = child.value.trim();
        node.children[i] = makeMathNode("math", true, tex, `$$\n${tex}\n$$`, child.position);
      } else {
        walk(child);
      }
    }
  };
  walk(tree);
}

/** react-markdown の remarkPlugins に渡す数式プラグイン */
export function remarkMath(this: { data(): object }) {
  const data = this.data() as Record<string, unknown>;
  const micromarkExtensions = (data.micromarkExtensions as unknown[] | undefined) ?? (data.micromarkExtensions = []);
  const fromMarkdownExtensions = (data.fromMarkdownExtensions as unknown[] | undefined) ?? (data.fromMarkdownExtensions = []);
  micromarkExtensions.push(mathSyntaxExtension);
  fromMarkdownExtensions.push(mathFromMarkdownExtension);
  return convertMathCodeBlocks;
}

const MATH_FENCE_RE = /(?:^|\r?\n)(?:[ \t>]|[-*+](?=[ \t])|\d+[.)](?=[ \t]))*(?:```+|~~~+)[ \t]*math(?:[ \t]|\r?\n|$)/i;

/** Markdown 本文に数式（`$…$`・`$$…$$`・```` ```math ````）が含まれそうか（KaTeX の遅延読み込み判定に使う） */
export function hasMarkdownMath(content: string): boolean {
  // Markdown では `\\` がバックスラッシュのエスケープなので、`\\$x$` が `\$` と誤認されないよう先に無害化する
  return hasMath(content.replace(/\\\\/g, "__")) || MATH_FENCE_RE.test(content);
}
