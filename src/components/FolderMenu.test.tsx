// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloseConfirmDialog } from "./CloseConfirmDialog";
import { FolderMenu, folderLabel, formatFolderName } from "./FolderMenu";
import { WelcomeScreen } from "./WelcomeScreen";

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

describe("folderLabel", () => {
  it("Windows と POSIX のパスをフォルダ名と親パスに分ける", () => {
    expect(folderLabel("C:\\Users\\alice\\docs")).toEqual({ name: "docs", parent: "C:\\Users\\alice" });
    expect(folderLabel("C:\\Users\\alice\\docs\\")).toEqual({ name: "docs", parent: "C:\\Users\\alice" });
    expect(folderLabel("C:\\docs")).toEqual({ name: "docs", parent: "C:\\" });
    expect(folderLabel("C:\\")).toEqual({ name: "C:\\", parent: "" });
    expect(folderLabel("\\\\server\\share\\meeting")).toEqual({ name: "meeting", parent: "\\\\server\\share" });
    expect(folderLabel("/Users/alice/specs/")).toEqual({ name: "specs", parent: "/Users/alice" });
    expect(folderLabel("/specs")).toEqual({ name: "specs", parent: "/" });
    expect(folderLabel("/")).toEqual({ name: "/", parent: "" });
  });

  it("formatFolderName は末尾の区切りを重複させない", () => {
    expect(formatFolderName("docs")).toBe("docs/");
    expect(formatFolderName("C:\\")).toBe("C:\\");
    expect(formatFolderName("/")).toBe("/");
  });
});

describe("FolderMenu", () => {
  const recent = ["C:\\work\\projectA\\docs", "C:\\work\\projectB\\specs"];

  it("クリックでメニューを開き、最近のフォルダ切替・別フォルダ選択・履歴削除ができる", () => {
    const onPickFolder = vi.fn();
    const onOpenFolder = vi.fn();
    const onRemoveRecent = vi.fn();
    const el = render(
      <FolderMenu
        root={recent[0]}
        recentFolders={recent}
        onPickFolder={onPickFolder}
        onOpenFolder={onOpenFolder}
        onRemoveRecent={onRemoveRecent}
      />,
    );

    const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup='menu']")!;
    expect(trigger.textContent).toContain("docs/");
    expect(el.querySelector("[role='menu']")).toBeNull();

    // メニューを開く
    act(() => trigger.click());
    expect(el.querySelector("[role='menu']")).not.toBeNull();
    // いま開いているフォルダには削除ボタンを出さない
    expect(el.querySelector("button[aria-label='docs を履歴から外す']")).toBeNull();
    const removeSpecs = el.querySelector<HTMLButtonElement>("button[aria-label='specs を履歴から外す']")!;
    expect(removeSpecs).not.toBeNull();

    // 履歴削除はメニューを閉じずに呼ぶ
    act(() => removeSpecs.click());
    expect(onRemoveRecent).toHaveBeenCalledWith(recent[1]);
    expect(el.querySelector("[role='menu']")).not.toBeNull();

    // 別の最近のフォルダを押すと onOpenFolder が呼ばれて閉じる
    const items = [...el.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
    const specsItem = items.find((b) => b.textContent?.includes("specs/"))!;
    act(() => specsItem.click());
    expect(onOpenFolder).toHaveBeenCalledWith(recent[1]);
    expect(el.querySelector("[role='menu']")).toBeNull();

    // いま開いているフォルダを押しても onOpenFolder は呼ばれず閉じる
    act(() => trigger.click());
    const currentItem = [...el.querySelectorAll<HTMLButtonElement>("[role='menuitem']")].find((b) =>
      b.textContent?.includes("docs/"),
    )!;
    act(() => currentItem.click());
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[role='menu']")).toBeNull();

    // 「別のフォルダを開く...」を押すと onPickFolder が呼ばれて閉じる
    act(() => trigger.click());
    const pickItem = [...el.querySelectorAll<HTMLButtonElement>("[role='menuitem']")].find((b) =>
      b.textContent?.includes("別のフォルダを開く"),
    )!;
    act(() => pickItem.click());
    expect(onPickFolder).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[role='menu']")).toBeNull();
  });

  it("Esc と外側クリックで閉じ、Esc ではボタンにフォーカスを戻す", () => {
    const el = render(
      <FolderMenu
        root={recent[0]}
        recentFolders={recent}
        onPickFolder={vi.fn()}
        onOpenFolder={vi.fn()}
        onRemoveRecent={vi.fn()}
      />,
    );
    const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup='menu']")!;

    act(() => trigger.click());
    expect(el.querySelector("[role='menu']")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(el.querySelector("[role='menu']")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    act(() => trigger.click());
    expect(el.querySelector("[role='menu']")).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(el.querySelector("[role='menu']")).toBeNull();
  });

  it("前面に CloseConfirmDialog があるときは Esc を横取りしない", () => {
    const onCancel = vi.fn();
    const el = render(
      <>
        <FolderMenu
          root={recent[0]}
          recentFolders={recent}
          onPickFolder={vi.fn()}
          onOpenFolder={vi.fn()}
          onRemoveRecent={vi.fn()}
        />
        <CloseConfirmDialog reasons={["未保存の下書きがあります"]} onCancel={onCancel} onConfirm={vi.fn()} />
      </>,
    );
    const trigger = el.querySelector<HTMLButtonElement>("button[aria-haspopup='menu']")!;
    act(() => trigger.click());
    expect(el.querySelector("[role='menu']")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[role='menu']")).not.toBeNull();
  });
});

describe("WelcomeScreen", () => {
  it("履歴が空なら一覧を出さず、履歴があればクリックで開いたり履歴から外せる", () => {
    const onPickFolder = vi.fn();
    const onOpenFolder = vi.fn();
    const onRemoveRecent = vi.fn();
    const el = render(
      <WelcomeScreen
        error={null}
        recentFolders={[]}
        onPickFolder={onPickFolder}
        onOpenFolder={onOpenFolder}
        onRemoveRecent={onRemoveRecent}
      />,
    );
    expect(el.querySelector("section[aria-label='最近開いたフォルダ']")).toBeNull();

    act(() =>
      root!.render(
        <WelcomeScreen
          error={null}
          recentFolders={["C:\\docs\\a", "C:\\docs\\b"]}
          onPickFolder={onPickFolder}
          onOpenFolder={onOpenFolder}
          onRemoveRecent={onRemoveRecent}
        />,
      ),
    );
    const section = el.querySelector("section[aria-label='最近開いたフォルダ']")!;
    expect(section).not.toBeNull();
    const openB = [...section.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("b/"))!;
    act(() => openB.click());
    expect(onOpenFolder).toHaveBeenCalledWith("C:\\docs\\b");

    const removeA = section.querySelector<HTMLButtonElement>("button[aria-label='a を履歴から外す']")!;
    act(() => removeA.click());
    expect(onRemoveRecent).toHaveBeenCalledWith("C:\\docs\\a");
  });
});
