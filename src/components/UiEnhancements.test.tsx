// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocEntry } from "../lib/api";
import type { BoardData, BoardItem, FolderNote } from "../lib/board";
import type { LedgerData } from "../lib/ledger";
import type { AllNotesData } from "../lib/noteSearch";
import type { Note } from "../lib/notesFile";
import { loadKatex } from "../lib/katex";
import { useShortcuts } from "../hooks/useShortcuts";
import { AppHeader } from "./AppHeader";
import { Banners } from "./Banners";
import { FileTree, filterDocs } from "./FileTree";
import { FolderBoard } from "./FolderBoard";
import { MathText } from "./MathText";
import { MinutesDialog } from "./MinutesDialog";
import { NotesPanel, type NoteView } from "./NotesPanel";
import { ReviewDialog } from "./ReviewDialog";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(node: ReactNode): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const sampleAnchor = (quote = "引用文") => ({
  type: "text" as const,
  quote,
  prefix: "",
  suffix: "",
  start: 0,
  end: quote.length,
  sourceSha256: "sha",
});

function sampleNote(id: string, patch: Partial<Note> = {}): Note {
  return {
    id,
    comment: "テストコメント",
    createdAt: "2026-12-20T01:00:00.000Z",
    updatedAt: "2026-12-20T01:00:00.000Z",
    anchor: sampleAnchor(),
    ...patch,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Task 7: AppHeader と Banners", () => {
  it("AppHeader は狭幅折り返し・日本語表記統一・保存状態の色分け・検索/ヘルプ起動ができる", () => {
    const onOpenSearch = vi.fn();
    const onOpenHelp = vi.fn();
    const el = render(
      <AppHeader
        root="C:\\docs"
        currentPath="spec.md"
        treeOpen={true}
        onToggleTree={vi.fn()}
        layout="side"
        onToggleLayout={vi.fn()}
        recentFolders={["C:\\docs"]}
        onPickFolder={vi.fn()}
        onOpenFolder={vi.fn()}
        onRemoveRecent={vi.fn()}
        onOpenBoard={vi.fn()}
        onOpenSearch={onOpenSearch}
        onOpenReview={vi.fn()}
        onOpenHelp={onOpenHelp}
        author={<span>名前</span>}
        saveState="error"
        saveError="書込失敗"
        hasNotesFile={true}
        redSheet={null}
      />,
    );

    const header = el.querySelector("header")!;
    expect(header.className).toContain("flex-wrap");
    const texts = [...header.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(texts).toContain("一覧");
    expect(texts).toContain("左右");
    expect(texts).toContain("ボード");
    expect(texts).toContain("検索");
    expect(texts).toContain("復習");
    expect(texts).toContain("?");
    expect(texts).not.toContain("TREE");
    expect(texts).not.toContain("BOARD");

    const saveBadge = [...header.querySelectorAll("span")].find((s) => s.textContent === "保存: エラー")!;
    expect(saveBadge.className).toContain("text-warn");

    const searchBtn = [...header.querySelectorAll("button")].find((b) => b.textContent?.trim() === "検索")!;
    const helpBtn = header.querySelector<HTMLButtonElement>("button[aria-label='ショートカット・記法の早見表']")!;
    act(() => {
      searchBtn.click();
      helpBtn.click();
    });
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
    expect(onOpenHelp).toHaveBeenCalledTimes(1);
  });

  it("Banners はエラー・競合・期限通知・警告・通常お知らせを役割と色で区別する", () => {
    const el = render(
      <Banners
        errors={["読み込みエラー"]}
        notice="付け替えました"
        onDismissNotice={vi.fn()}
        dueNotice="期限切れ 1件の宿題があります"
        onShowBoard={vi.fn()}
        onDismissDue={vi.fn()}
        conflictNotice="外部で変更されました"
        onDismissConflict={vi.fn()}
        invalid={{ path: "a.md", count: 2 }}
        stale={{ total: 1, moved: 1, fuzzy: 0, orphaned: 0 }}
      />,
    );

    const alerts = [...el.querySelectorAll("[role='alert']")];
    expect(alerts.length).toBe(2);
    expect(alerts[0].className).toContain("border-l-warn");
    expect(alerts[1].className).toContain("border-l-warn");

    const statuses = [...el.querySelectorAll("[role='status']")];
    expect(statuses.length).toBe(2);
    expect(statuses[0].className).toContain("border-l-dim");
    expect(statuses[1].className).toContain("border-l-accent");
    expect(statuses[1].textContent).toContain("ボードで見る");
  });
});

describe("Task 8: モーダル A11y・削除確認キー操作・ショートカット", () => {
  it("ShortcutHelpDialog は aria-modal を持ち、Tab 循環と閉じた後のフォーカス復帰ができる", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "open";
    document.body.appendChild(trigger);
    trigger.focus();

    const onClose = vi.fn();
    const el = render(<ShortcutHelpDialog onClose={onClose} />);
    const dialog = el.querySelector<HTMLElement>("[role='dialog']")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const closeBtn = dialog.querySelector<HTMLButtonElement>("button")!;
    expect(document.activeElement).toBe(closeBtn);

    // Tab でダイアログ内に留まる
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(closeBtn);

    // Esc で閉じるコールバックが呼ばれる
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // アンマウントすると開く前のボタンへフォーカスが戻る
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("ReviewDialog と MinutesDialog も aria-modal を持ちフォーカストラップする", () => {
    const el1 = render(
      <ReviewDialog cards={{ items: [], unreadable: [] }} error={null} currentPath="a.md" onGrade={async () => null} onJump={vi.fn()} onClose={vi.fn()} />,
    );
    const rev = el1.querySelector<HTMLElement>("[role='dialog']")!;
    expect(rev.getAttribute("aria-modal")).toBe("true");

    act(() => root!.unmount());
    host!.remove();

    const el2 = render(
      <MinutesDialog root="C:\\docs" docPath="a.md" views={[]} session={null} mode="minutes" onClose={vi.fn()} />,
    );
    const min = el2.querySelector<HTMLElement>("[role='dialog']")!;
    expect(min.getAttribute("aria-modal")).toBe("true");
    const buttons = [...min.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const lastBtn = buttons[buttons.length - 1];
    lastBtn.focus();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(min.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(lastBtn);
  });

  it("NotesPanel の削除確認は y で確定、n / Esc でキャンセルして削除ボタンへフォーカスを戻す", () => {
    const onDelete = vi.fn();
    const n = sampleNote("n-1");
    const view: NoteView = { note: n, status: "ok", stale: false, target: null, sortKey: 0 };
    const el = render(
      <NotesPanel
        items={[view]}
        activeId={null}
        focusTick={0}
        draft={null}
        hasSelection={false}
        sortMode="position"
        onSortMode={vi.fn()}
        filter="all"
        onFilter={vi.fn()}
        counts={{ all: 1, open: 0, memo: 1, decision: 0, action: 0, question: 0, risk: 0, memorize: 0 }}
        sessions={[]}
        session={null}
        onSession={vi.fn()}
        query=""
        onQuery={vi.fn()}
        onExportMinutes={vi.fn()}
        onExportStudyNote={vi.fn()}
        onAddFromSelection={vi.fn()}
        onAddPlace={vi.fn()}
        canAddPlace={true}
        templates={[]}
        onDraftSave={vi.fn()}
        onDraftCancel={vi.fn()}
        onUpdate={vi.fn()}
        onToggleDone={vi.fn()}
        onDelete={onDelete}
        onJump={vi.fn()}
        onReattach={vi.fn()}
        onPickSupersede={vi.fn()}
        onClearSupersede={vi.fn()}
        undo={null}
        onUndo={vi.fn()}
        onDismissUndo={vi.fn()}
        isHidden={() => false}
        isSheetCovered={() => false}
        onToggleSheet={vi.fn()}
      />,
    );

    const findBtn = (label: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);

    // 削除を押すと確認状態になり y ボタンにフォーカスする
    act(() => findBtn("削除")!.click());
    const yesBtn = findBtn("y")!;
    expect(yesBtn).toBeDefined();
    expect(document.activeElement).toBe(yesBtn);

    // Esc でキャンセルされ、削除ボタンにフォーカスが戻る
    act(() => {
      yesBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(findBtn("y")).toBeUndefined();
    expect(document.activeElement).toBe(findBtn("削除"));

    // もう一度開いて n でキャンセル
    act(() => findBtn("削除")!.click());
    act(() => {
      findBtn("y")!.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }));
    });
    expect(onDelete).not.toHaveBeenCalled();

    // Ctrl+Y のような修飾キー付きでは削除されない
    act(() => findBtn("削除")!.click());
    act(() => {
      findBtn("y")!.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(onDelete).not.toHaveBeenCalled();

    // 削除確認中に本文をダブルクリックして編集に入ると、編集後に古い削除確認が復活しない
    const body = el.querySelector("p[title='ダブルクリックで編集']")!;
    act(() => {
      body.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    act(() => findBtn("キャンセル")!.click());
    expect(findBtn("y")).toBeUndefined();

    // もう一度開いて y で削除確定
    act(() => findBtn("削除")!.click());
    act(() => {
      findBtn("y")!.dispatchEvent(new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }));
    });
    expect(onDelete).toHaveBeenCalledWith("n-1");
  });

  it("useShortcuts は ? でヘルプ、Ctrl+Shift+F で横断検索を開く（入力欄での ? は無視）", () => {
    const onOpenHelp = vi.fn();
    const onOpenSearch = vi.fn();
    function Harness() {
      useShortcuts({
        enabled: true,
        canUndo: false,
        onUndo: vi.fn(),
        onAddNote: vi.fn(),
        onAddPlace: vi.fn(),
        onOpenHelp,
        onOpenSearch,
      });
      return <input aria-label="box" />;
    }
    const el = render(<Harness />);
    const input = el.querySelector("input")!;

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true }));
    });
    expect(onOpenHelp).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true }));
    });
    expect(onOpenHelp).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
  });
});

describe("Task 9: 数式表示・ファイルツリー絞込・全ノート横断検索", () => {
  it("MathText inline は $$...$$ をブロック化せずインラインで描く", async () => {
    await loadKatex();
    const el = render(<MathText text="式: $$x^2 + 1$$" inline />);
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.querySelector(".katex-display")).toBeNull();
  });

  it("FolderBoard のボード・台帳・全ノート検索で数式が KaTeX 描画され、全ノート検索がメモ・暗記を横断できる", async () => {
    await loadKatex();
    const taskItem: BoardItem = {
      docPath: "math.md",
      docExists: true,
      where: "L10",
      kind: "action",
      note: sampleNote("act-1", { kind: "action", comment: "公式 $E=mc^2$ を確認" }),
    };
    const decItem: FolderNote = {
      docPath: "spec.md",
      docExists: true,
      where: "§ 設計",
      note: sampleNote("dec-1", { kind: "decision", comment: "しきい値は $\\alpha=0.05$ とする" }),
    };
    const memItem: FolderNote = {
      docPath: "study.md",
      docExists: true,
      where: "p.3",
      note: sampleNote("mem-1", {
        kind: "memorize",
        comment: "二次方程式の解の公式 $x = \\frac{-b}{2a}$",
        anchor: sampleAnchor("判別式 D = b^2 - 4ac"),
      }),
    };
    const board: BoardData = { items: [taskItem], unreadable: [] };
    const decisions: LedgerData = { items: [decItem], unreadable: [] };
    const allNotes: AllNotesData = { items: [taskItem, decItem, memItem], unreadable: [] };
    const onClose = vi.fn();

    // 1. 宿題ボードで数式描画
    const el = render(
      <FolderBoard
        root="C:\\docs"
        tab="tasks"
        onTab={vi.fn()}
        board={board}
        decisions={decisions}
        allNotes={allNotes}
        error={null}
        onJump={vi.fn()}
        onSetDone={async () => null}
        onClose={onClose}
      />,
    );
    expect(el.querySelector("[role='dialog']")?.getAttribute("aria-modal")).toBe("true");
    expect(el.querySelector(".katex")).not.toBeNull();

    // 2. 決定事項台帳で数式描画
    act(() =>
      root!.render(
        <FolderBoard
          root="C:\\docs"
          tab="decisions"
          onTab={vi.fn()}
          board={board}
          decisions={decisions}
          allNotes={allNotes}
          error={null}
          onJump={vi.fn()}
          onSetDone={async () => null}
          onClose={onClose}
        />,
      ),
    );
    expect(el.querySelector(".katex")).not.toBeNull();

    // 3. 全ノート検索タブでメモ・暗記を含めて検索し、引用ヒット時は引用を補足表示
    act(() =>
      root!.render(
        <FolderBoard
          root="C:\\docs"
          tab="search"
          onTab={vi.fn()}
          board={board}
          decisions={decisions}
          allNotes={allNotes}
          error={null}
          onJump={vi.fn()}
          onSetDone={async () => null}
          onClose={onClose}
        />,
      ),
    );
    expect(el.textContent).toContain("二次方程式の解の公式");
    expect(el.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(3);

    const searchInput = el.querySelector<HTMLInputElement>("input[aria-label='フォルダ内の全ノートを検索']")!;
    act(() => setInputValue(searchInput, "判別式"));
    expect(el.textContent).toContain("引用: 「判別式 D = b^2 - 4ac」");
    expect(el.textContent).not.toContain("しきい値は");

    // 検索語があるときの Esc は検索語を消すだけでダイアログを閉じない
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(searchInput.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    // 検索語が空のときの Esc でダイアログが閉じる
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("FileTree はファイル名絞込・ノートありトグル・フィルタ時の自動展開・*強調ができる", () => {
    const docs: DocEntry[] = [
      { path: "a/alpha.md", hasNotes: true },
      { path: "a/beta.md", hasNotes: false },
      { path: "b/gamma.pdf", hasNotes: true },
    ];
    expect(filterDocs(docs, "ａ beta", false).map((d) => d.path)).toEqual(["a/beta.md"]);
    expect(filterDocs(docs, "", true).map((d) => d.path)).toEqual(["a/alpha.md", "b/gamma.pdf"]);

    const onOpen = vi.fn();
    const el = render(<FileTree docs={docs} current={null} onOpen={onOpen} />);

    // * 印が accent 色で表示されている
    const stars = [...el.querySelectorAll("span[title='ノートあり']")];
    expect(stars.length).toBe(2);
    expect(stars[0].className).toContain("text-accent");

    // フォルダ a/ を折り畳む
    const dirA = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("a/"))!;
    act(() => dirA.click());
    expect(el.textContent).not.toContain("alpha.md");

    // ファイル名で絞込すると折り畳んだフォルダも自動展開されて表示される
    const input = el.querySelector<HTMLInputElement>("input[aria-label='ファイル名で絞り込み']")!;
    act(() => setInputValue(input, "alpha"));
    expect(el.textContent).toContain("alpha.md");
    expect(el.textContent).not.toContain("gamma.pdf");

    // Esc で検索語をクリア
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe("");

    // ノートありトグルでノートあり資料だけ表示（かつフォルダ自動展開）
    const notesToggle = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("ノートあり"),
    )!;
    act(() => notesToggle.click());
    expect(notesToggle.getAttribute("aria-pressed")).toBe("true");
    expect(el.textContent).toContain("alpha.md");
    expect(el.textContent).toContain("gamma.pdf");
    expect(el.textContent).not.toContain("beta.md");

    // フィルタ中でもフォルダの開閉が効き、フィルタ解除後は元の折り畳み状態に戻る
    const dirAFiltered = [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("a/"))!;
    act(() => dirAFiltered.click());
    expect(el.textContent).not.toContain("alpha.md");
    act(() => notesToggle.click());
    // もともと a/ は折り畳んでいたので、フィルタ解除後も折り畳まれたまま
    expect(el.textContent).not.toContain("alpha.md");
    expect(el.textContent).toContain("gamma.pdf");
  });

  it("コメントが空の引用文や置き換え元のファイルパス内の $ は数式として解釈しない", async () => {
    await loadKatex();
    const quoteOnly: FolderNote = {
      docPath: "budget_$x$to$y$.md",
      docExists: true,
      where: "L1",
      note: sampleNote("d-old", {
        kind: "decision",
        comment: "",
        anchor: sampleAnchor("引用内の $a+b$ は生文字のまま"),
      }),
    };
    const newer: FolderNote = {
      docPath: "spec.md",
      docExists: true,
      where: "L2",
      note: sampleNote("d-new", {
        kind: "decision",
        comment: "新しい決定 $x=1$",
        supersedes: { doc: "budget_$x$to$y$.md", id: "d-old", text: "" },
      }),
    };
    const decisions: LedgerData = { items: [quoteOnly, newer], unreadable: [] };
    const el = render(
      <FolderBoard
        root="C:\\docs"
        tab="decisions"
        onTab={vi.fn()}
        board={{ items: [], unreadable: [] }}
        decisions={decisions}
        allNotes={decisions}
        error={null}
        onJump={vi.fn()}
        onSetDone={async () => null}
        onClose={vi.fn()}
      />,
    );
    // コメントのある newer だけが KaTeX 描画される（quoteOnly の引用・ファイルパス内の $x$to$y$ は数式化しない）
    expect(el.querySelectorAll(".katex").length).toBe(2); // newer の本体行 + quoteOnly の「→ 置き換え先」行
    expect(el.textContent).toContain("引用内の $a+b$ は生文字のまま");
    expect(el.textContent).toContain("budget_$x$to$y$.md");
  });
});
