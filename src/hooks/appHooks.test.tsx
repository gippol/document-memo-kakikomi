// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloseConfirmDialog } from "../components/CloseConfirmDialog";
import type { NoteView } from "../components/NotesPanel";
import { api } from "../lib/api";
import { formatDate } from "../lib/noteMeta";
import { serializeNotesFile, type Note, type NotesFile } from "../lib/notesFile";
import { closeReasons, useCloseGuard, type CloseCheckState, type CloseWindowAdapter } from "./useCloseGuard";
import { useDeleteUndo } from "./useDeleteUndo";
import { useDueNotice } from "./useDueNotice";
import { useNoteList } from "./useNoteList";
import { useRedSheet } from "./useRedSheet";
import { useShortcuts } from "./useShortcuts";
import { pickInitialDoc, useWorkspace } from "./useWorkspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** フックを部品の中で動かし、最新の戻り値を返す関数を返す */
function mount<T>(useHook: () => T): () => T {
  const out: { current: T | null } = { current: null };
  function Probe() {
    out.current = useHook();
    return null;
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe />));
  return () => out.current!;
}

const anchor = { type: "text" as const, quote: "引用", prefix: "", suffix: "", start: 0, end: 2, sourceSha256: "x" };

function note(id: string, n: Partial<Note> = {}): Note {
  return { id, comment: id, createdAt: "2026-11-20T03:00:00.000Z", updatedAt: "2026-11-20T03:00:00.000Z", anchor, ...n };
}

const view = (n: Note): NoteView => ({ note: n, status: "ok", stale: false, target: null, sortKey: 0 });

describe("useNoteList", () => {
  const views = [
    view(note("memo-old")),
    view(note("action-new", { kind: "action", createdAt: "2026-11-27T03:00:00.000Z" })),
  ];

  it("絞り込み・回で隠れているノートを focus すると、絞り込みと回を外して選ぶ", () => {
    const get = mount(() => useNoteList(views));
    act(() => {
      get().setFilter("action");
      // 新しい回（action-new の作成日）だけにする
      get().setSession(get().sessions[0].date);
    });
    expect(get().sortedViews.map((v) => v.note.id)).toEqual(["action-new"]);
    const tick = get().focusTick;

    act(() => get().focus(views[0].note));
    expect(get().filter).toBe("all");
    expect(get().session).toBeNull();
    expect(get().activeId).toBe("memo-old");
    expect(get().focusTick).toBe(tick + 1);
  });

  it("見えているノートを focus しても絞り込みは変えない", () => {
    const get = mount(() => useNoteList(views));
    act(() => get().setFilter("action"));
    act(() => get().focus(views[1].note));
    expect(get().filter).toBe("action");
    expect(get().activeId).toBe("action-new");
  });

  it("unhide は回を指定した回に切り替えられる（追加したノートは今日の回へ）", () => {
    const get = mount(() => useNoteList(views));
    act(() => get().setSession("2026-11-27"));
    act(() => get().unhide({ createdAt: "2026-11-29T03:00:00.000Z" }, "2026-11-29"));
    expect(get().session).toBe("2026-11-29");
  });

  it("reset で選択・回・検索を戻す（絞り込みと並べ方は残す）", () => {
    const get = mount(() => useNoteList(views));
    act(() => {
      get().setActiveId("memo-old");
      get().setSession("2026-11-27");
      get().setFilter("action");
      get().setQuery("action");
    });
    act(() => get().reset());
    expect(get().activeId).toBeNull();
    expect(get().session).toBeNull();
    expect(get().query).toBe("");
    expect(get().filter).toBe("action");
  });

  it("検索で隠れているノートを focus すると検索語を外し、見えているノートなら残す", () => {
    const get = mount(() => useNoteList(views));
    act(() => get().setQuery("action"));
    expect(get().sortedViews.map((v) => v.note.id)).toEqual(["action-new"]);

    act(() => get().focus(views[1].note));
    expect(get().query).toBe("action");

    act(() => get().focus(views[0].note));
    expect(get().query).toBe("");
    expect(get().activeId).toBe("memo-old");
  });
});

describe("useDeleteUndo", () => {
  it("削除して取り消すと、元の位置に戻して onRestored を呼ぶ", () => {
    let file: NotesFile = { version: 1, source: { file: "a.md" }, notes: [note("n1"), note("n2"), note("n3")], invalid: [] };
    const onRestored = vi.fn();
    const get = mount(() =>
      useDeleteUndo({
        root: "C:/root",
        currentPath: "a.md",
        canEdit: true,
        updateNotes: (fn) => {
          file = fn(file);
        },
        onRestored,
      }),
    );
    expect(get().canUndo).toBe(false);

    act(() => get().deleteNote("n2"));
    expect(file.notes.map((n) => n.id)).toEqual(["n1", "n3"]);
    expect(get().canUndo).toBe(true);
    expect(get().toast).toEqual({ label: "n2" });

    act(() => get().undo());
    expect(file.notes.map((n) => n.id)).toEqual(["n1", "n2", "n3"]);
    expect(onRestored).toHaveBeenCalledWith(expect.objectContaining({ id: "n2" }));
    expect(get().canUndo).toBe(false);
    expect(get().toast).toBeNull();
  });
});

describe("useShortcuts", () => {
  const press = (key: string, opts: KeyboardEventInit = {}, target: EventTarget = document.body) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts }));
    });

  function setup(opts: { enabled?: boolean; canUndo?: boolean } = {}) {
    const h = { onUndo: vi.fn(), onAddNote: vi.fn(), onAddPlace: vi.fn() };
    mount(() => useShortcuts({ enabled: opts.enabled ?? true, canUndo: opts.canUndo ?? true, ...h }));
    return h;
  }

  it("Ctrl+M でノート、Ctrl+Shift+M で全体メモ、Ctrl+Z で取り消し", () => {
    const h = setup();
    press("m", { ctrlKey: true });
    press("M", { ctrlKey: true, shiftKey: true });
    press("z", { ctrlKey: true });
    expect(h.onAddNote).toHaveBeenCalledTimes(1);
    expect(h.onAddPlace).toHaveBeenCalledTimes(1);
    expect(h.onUndo).toHaveBeenCalledTimes(1);
  });

  it("入力欄の Ctrl+Z / Ctrl+M・IME 変換中・Alt 併用は横取りしない", () => {
    const h = setup();
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    press("z", { ctrlKey: true }, input);
    press("m", { ctrlKey: true }, input);
    press("M", { ctrlKey: true, shiftKey: true }, input);
    press("m", { ctrlKey: true, isComposing: true });
    press("m", { ctrlKey: true, altKey: true });
    expect(h.onUndo).not.toHaveBeenCalled();
    expect(h.onAddNote).not.toHaveBeenCalled();
    expect(h.onAddPlace).not.toHaveBeenCalled();
    input.remove();
  });

  it("戻せる削除が無いとき・ダイアログを開いているときは受けない", () => {
    const h = setup({ canUndo: false });
    press("z", { ctrlKey: true });
    expect(h.onUndo).not.toHaveBeenCalled();
    act(() => root?.unmount());
    host?.remove();

    const h2 = setup({ enabled: false });
    press("m", { ctrlKey: true });
    press("z", { ctrlKey: true });
    expect(h2.onAddNote).not.toHaveBeenCalled();
    expect(h2.onUndo).not.toHaveBeenCalled();
  });
});

describe("useRedSheet", () => {
  const k = { id: "k", kind: "memorize" as const };
  const m = { id: "m" };

  it("クリックで見せ、隠し方を変えると全部隠し直す", () => {
    const get = mount(() => useRedSheet("a.md"));
    expect(get().isHidden(k)).toBe(false);
    act(() => get().setMode("memorize"));
    expect([get().isCovered(k), get().isCovered(m)]).toEqual([true, false]);
    expect([get().isHidden(k), get().isHidden(m)]).toEqual([true, false]);
    // 対象でないノートは切り替えない
    act(() => get().toggle(m));
    expect(get().revealedCount).toBe(0);
    act(() => get().toggle(k));
    expect(get().isHidden(k)).toBe(false);
    expect(get().isCovered(k)).toBe(true);
    act(() => get().setMode("all"));
    expect([get().isHidden(k), get().isHidden(m)]).toEqual([true, true]);
  });

  it("資料を替えると見せたものを隠し直す（隠し方は残す）", () => {
    const out: { current: ReturnType<typeof useRedSheet> | null } = { current: null };
    function Probe({ path }: { path: string }) {
      out.current = useRedSheet(path);
      return null;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Probe path="a.md" />));
    act(() => out.current!.setMode("all"));
    act(() => out.current!.toggle(k));
    expect(out.current!.revealedCount).toBe(1);
    act(() => root!.render(<Probe path="b.md" />));
    expect(out.current!.revealedCount).toBe(0);
    expect(out.current!.mode).toBe("all");
  });
});

describe("useCloseGuard", () => {
  function fakeWindow() {
    let handler: ((e: { preventDefault(): void }) => void | Promise<void>) | null = null;
    const destroy = vi.fn(async () => {});
    const unlisten = vi.fn();
    const adapter: CloseWindowAdapter = {
      onCloseRequested: async (h) => {
        handler = h;
        return unlisten;
      },
      destroy,
    };
    const triggerClose = async () => {
      const preventDefault = vi.fn();
      await act(async () => {
        await handler?.({ preventDefault });
      });
      return preventDefault;
    };
    return { adapter, destroy, unlisten, triggerClose };
  }

  it("問題が無ければ flushSave だけ実行してそのまま閉じる", async () => {
    const win = fakeWindow();
    const flushSave = vi.fn(async () => {});
    const get = mount(() =>
      useCloseGuard({
        flushSave,
        getState: () => ({ hasUnsavedDraft: false, saveError: null, conflictNotice: null }),
        windowAdapter: win.adapter,
      }),
    );

    const preventDefault = await win.triggerClose();
    expect(flushSave).toHaveBeenCalledTimes(1);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(get().pendingReasons).toBeNull();
  });

  it("書きかけ・保存失敗・競合があるときは終了を止めて理由を返し、confirmClose で閉じる", async () => {
    const win = fakeWindow();
    const state: CloseCheckState = { hasUnsavedDraft: true, saveError: null, conflictNotice: null };
    const flushSave = vi.fn(async () => {
      // flushSave 中に保存エラーと競合が発生するケースも拾える
      state.saveError = "disk full";
      state.conflictNotice = "退避しました";
    });
    const get = mount(() => useCloseGuard({ flushSave, getState: () => state, windowAdapter: win.adapter }));

    const preventDefault = await win.triggerClose();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(get().pendingReasons).toHaveLength(3);
    expect(closeReasons(state)[0]).toContain("disk full");

    // ダイアログ表示中に再度閉じるを押しても preventDefault される
    const secondPrevent = await win.triggerClose();
    expect(secondPrevent).toHaveBeenCalledTimes(1);
    expect(flushSave).toHaveBeenCalledTimes(1);

    act(() => get().cancelClose());
    expect(get().pendingReasons).toBeNull();

    await win.triggerClose();
    await act(async () => {
      await get().confirmClose();
    });
    expect(win.destroy).toHaveBeenCalledTimes(1);
    expect(get().pendingReasons).toBeNull();
  });

  it("CloseConfirmDialog の Esc は背面モーダルの keydown リスナーへ伝播しない", () => {
    const behindEsc = vi.fn();
    window.addEventListener("keydown", behindEsc);
    const onCancel = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<CloseConfirmDialog reasons={["書きかけ"]} onCancel={onCancel} onConfirm={() => {}} />));
    try {
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(behindEsc).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", behindEsc);
    }
  });
});

describe("pickInitialDoc", () => {
  const docs = [
    { path: "a.md", hasNotes: false, size: 1024 },
    { path: "huge.pdf", hasNotes: true, size: 25 * 1024 * 1024 },
  ];

  it("初めて開くフォルダ（lastDoc なし）や前回の資料が消えた場合は自動オープンしない", () => {
    expect(pickInitialDoc(docs, null)).toEqual({ doc: null });
    expect(pickInitialDoc(docs, "missing.md")).toEqual({ doc: null });
  });

  it("前回開いていた通常サイズの資料は自動オープン対象として返す", () => {
    expect(pickInitialDoc(docs, "a.md")).toEqual({ doc: docs[0] });
  });

  it("前回開いていた資料でも上限サイズを超える場合は自動オープンをスキップする", () => {
    expect(pickInitialDoc(docs, "huge.pdf")).toEqual({ doc: null, skippedLarge: docs[1] });
  });
});

describe("useWorkspace loadingPath", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("openDoc の読み込み中は loadingPath が設定され、完了・失敗・後続切替で正しく更新される", async () => {
    vi.spyOn(api, "listAllowedFolders").mockResolvedValue([]);
    vi.spyOn(api, "onFsChanged").mockResolvedValue(() => {});
    vi.spyOn(api, "openFolder").mockResolvedValue(undefined);
    vi.spyOn(api, "listDocuments").mockResolvedValue({
      docs: [
        { path: "slow.md", hasNotes: false, size: 100 },
        { path: "fast.md", hasNotes: false, size: 100 },
        { path: "broken.md", hasNotes: false, size: 100 },
      ],
      orphans: [],
    });
    vi.spyOn(api, "readConfig").mockResolvedValue(null);
    vi.spyOn(api, "readNotes").mockResolvedValue(null);

    let resolveSlow!: (v: { content: string; sha256: string; encoding: string }) => void;
    let resolveFast!: (v: { content: string; sha256: string; encoding: string }) => void;
    vi.spyOn(api, "readDocument").mockImplementation((_r, rel) => {
      if (rel === "slow.md") return new Promise((res) => (resolveSlow = res));
      if (rel === "fast.md") return new Promise((res) => (resolveFast = res));
      return Promise.reject("不正なパスです: broken.md");
    });

    const get = mount(() => useWorkspace({ onBeforeOpen: () => {} }));
    await act(async () => {
      await get().openFolder("C:/ws");
    });
    expect(get().loadingPath).toBeNull();

    // slow.md の読み込み開始で loadingPath が入る
    let pSlow!: Promise<void>;
    await act(async () => {
      pSlow = get().openDoc("slow.md");
      await Promise.resolve();
    });
    expect(get().loadingPath).toBe("slow.md");

    // slow.md の途中で fast.md に切り替えると loadingPath が fast.md へ移る
    let pFast!: Promise<void>;
    await act(async () => {
      pFast = get().openDoc("fast.md");
      await Promise.resolve();
    });
    expect(get().loadingPath).toBe("fast.md");

    // fast.md が完了すると loadingPath がクリアされる
    await act(async () => {
      resolveFast({ content: "# fast", sha256: "f", encoding: "UTF-8" });
      await pFast;
    });
    expect(get().loadingPath).toBeNull();
    expect(get().currentPath).toBe("fast.md");

    // 遅れて完了した slow.md は画面も loadingPath も上書きしない
    await act(async () => {
      resolveSlow({ content: "# slow", sha256: "s", encoding: "UTF-8" });
      await pSlow;
    });
    expect(get().loadingPath).toBeNull();
    expect(get().currentPath).toBe("fast.md");

    // 失敗時も loadingPath が確実にクリアされる
    await act(async () => {
      await get().openDoc("broken.md");
    });
    expect(get().loadingPath).toBeNull();
    expect(get().error).toContain("不正なパスです");
  });
});

describe("useDueNotice", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function taskFile(path: string, notes: Note[]): NotesFile {
    return { version: 1, source: { file: path }, notes, invalid: [] };
  }

  it("現在資料のノート変更・ボード完了の refresh・外部変更と連動し、0 件になれば自動で閉じる", async () => {
    const today = formatDate(new Date());
    const n1 = note("t-1", { kind: "action", due: today });
    const n2 = note("t-2", { kind: "action", due: today });
    const f1 = taskFile("a.md", [n1]);
    const f2 = taskFile("b.md", [n2]);

    let diskEntries = [
      { path: "a.md", json: serializeNotesFile(f1), docExists: true },
      { path: "b.md", json: serializeNotesFile(f2), docExists: true },
    ];
    let fsCb: ((paths: string[]) => void) | null = null;
    vi.spyOn(api, "listAllNotes").mockImplementation(async () => diskEntries);
    vi.spyOn(api, "onFsChanged").mockImplementation(async (cb) => {
      fsCb = cb;
      return () => {};
    });

    const out: { current: ReturnType<typeof useDueNotice> | null } = { current: null };
    function Probe({ rootPath, curPath, file }: { rootPath: string | null; curPath: string | null; file: NotesFile | null }) {
      out.current = useDueNotice(rootPath, curPath, file);
      return null;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(<Probe rootPath="C:/ws" curPath="a.md" file={f1} />);
    });
    expect(out.current!.notice).toContain("今日が期限 2件");

    // 開いている資料（a.md）の宿題を完了にすると即座に 1 件へ減る
    const f1Done = taskFile("a.md", [{ ...n1, done: true }]);
    act(() => {
      root!.render(<Probe rootPath="C:/ws" curPath="a.md" file={f1Done} />);
    });
    expect(out.current!.notice).toContain("今日が期限 1件");

    // 書き込み同期後に別資料へ切り替えても古い 2 件に戻らない
    act(() => {
      out.current!.syncEntry("a.md", serializeNotesFile(f1Done));
      root!.render(<Probe rootPath="C:/ws" curPath="c.md" file={null} />);
    });
    expect(out.current!.notice).toContain("今日が期限 1件");

    // ボードから他資料（b.md）を完了にして refresh すると 0 件になり自動で閉じる
    const f2Done = taskFile("b.md", [{ ...n2, done: true }]);
    diskEntries = [
      { path: "a.md", json: serializeNotesFile(f1Done), docExists: true },
      { path: "b.md", json: serializeNotesFile(f2Done), docExists: true },
    ];
    await act(async () => {
      await out.current!.refresh();
    });
    expect(out.current!.notice).toBeNull();

    // 外部で再び未完了タスクが追加されると fs-changed 経由で再表示される
    vi.useFakeTimers();
    try {
      diskEntries = [
        { path: "a.md", json: serializeNotesFile(f1Done), docExists: true },
        { path: "b.md", json: serializeNotesFile(f2), docExists: true },
      ];
      act(() => {
        fsCb?.(["b.md.notes.json"]);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(350);
      });
      expect(out.current!.notice).toContain("今日が期限 1件");
    } finally {
      vi.useRealTimers();
    }

    // 閉じるを押すと以降は同じフォルダ内で再表示せず、別フォルダを開くとリセットされる
    act(() => out.current!.dismiss());
    expect(out.current!.notice).toBeNull();
    act(() => {
      root!.render(<Probe rootPath="C:/ws" curPath="a.md" file={f1} />);
    });
    expect(out.current!.notice).toBeNull();

    await act(async () => {
      root!.render(<Probe rootPath="C:/ws2" curPath={null} file={null} />);
    });
    expect(out.current!.notice).toContain("今日が期限 1件");
  });

  it("listAllNotes 通信中に syncEntry された書き込み結果が古い応答で上書きされない", async () => {
    const today = formatDate(new Date());
    const openTask = taskFile("a.md", [note("t-1", { kind: "action", due: today })]);
    const doneTask = taskFile("a.md", [note("t-1", { kind: "action", due: today, done: true })]);

    let resolveFetch!: (v: { path: string; json: string | null; docExists: boolean }[]) => void;
    vi.spyOn(api, "listAllNotes").mockImplementation(
      () => new Promise((res) => (resolveFetch = res)),
    );
    vi.spyOn(api, "onFsChanged").mockResolvedValue(() => {});

    const get = mount(() => useDueNotice("C:/ws", null, null));
    // listAllNotes 完了前に a.md が完了状態で書き込まれた
    act(() => {
      get().syncEntry("a.md", serializeNotesFile(doneTask));
    });
    // 古い未完了状態の listAllNotes が後から返ってきても syncEntry の新しい内容が優先される
    await act(async () => {
      resolveFetch([{ path: "a.md", json: serializeNotesFile(openTask), docExists: true }]);
    });
    expect(get().notice).toBeNull();
  });
});
