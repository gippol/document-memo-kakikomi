import { useEffect, useRef, useState } from "react";

/** フォルダパスを表示用の「フォルダ名」と「親パス」に分ける（Windows / POSIX 両対応） */
export function folderLabel(path: string): { name: string; parent: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return { name: path || "/", parent: "" };
  if (/^[A-Za-z]:$/.test(trimmed)) return { name: path, parent: "" };
  const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (sep < 0) return { name: trimmed, parent: "" };
  const name = trimmed.slice(sep + 1);
  const rawParent = trimmed.slice(0, sep);
  const parent = !rawParent || /^[A-Za-z]:$/.test(rawParent) ? trimmed.slice(0, sep + 1) : rawParent;
  return { name, parent };
}

/** フォルダ名に末尾の `/` を付けて見せる（すでに区切り文字で終わっていればそのまま） */
export function formatFolderName(name: string): string {
  return name.endsWith("/") || name.endsWith("\\") ? name : `${name}/`;
}

interface Props {
  root: string;
  recentFolders: string[];
  onPickFolder(): void;
  onOpenFolder(root: string): void;
  onRemoveRecent(root: string): void;
}

/**
 * ヘッダーのフォルダ切替メニュー。
 * いま開いているフォルダ名を押すと、最近開いたフォルダ一覧と「別のフォルダを開く...」を出す。
 */
export function FolderMenu({ root, recentFolders, onPickFolder, onOpenFolder, onRemoveRecent }: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [root]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const { name: rootName } = folderLabel(root);
  const others = recentFolders.filter((p) => p !== root);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`btn ${open ? "on" : ""}`}
        title={`${root}（クリックで最近のフォルダに切替）`}
      >
        <span className="inline-block max-w-[24ch] truncate align-bottom">{formatFolderName(rootName)}</span> ▾
      </button>

      {open && (
        <div
          role="menu"
          aria-label="資料フォルダの切り替え"
          className="absolute left-0 top-full z-40 mt-1 w-[46ch] max-w-[85vw] border border-line bg-panel shadow-lg"
        >
          <div className="border-b border-line p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onPickFolder();
              }}
              className="btn w-full text-left"
            >
              別のフォルダを開く...
            </button>
          </div>

          <div className="px-2 py-1 text-xs text-dim">
            最近開いたフォルダ{recentFolders.length > 0 ? ` (${recentFolders.length})` : ""}
          </div>

          <div className="max-h-72 overflow-auto border-t border-line">
            {recentFolders.length === 0 ? (
              <p className="px-2 py-2 text-dim">履歴はありません</p>
            ) : (
              <>
                {recentFolders.map((path) => {
                  const current = path === root;
                  const { name, parent } = folderLabel(path);
                  return (
                    <div
                      key={path}
                      className={`flex items-center gap-1 border-b border-line/60 last:border-b-0 ${
                        current ? "bg-hl/50" : "hover:bg-hl"
                      }`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpen(false);
                          if (!current) onOpenFolder(path);
                        }}
                        title={path}
                        className="flex min-w-0 flex-1 items-start gap-1 px-2 py-1 text-left cursor-pointer"
                      >
                        <span className={`inline-block w-[1.5ch] shrink-0 ${current ? "text-accent" : "text-dim"}`}>
                          {current ? "*" : ""}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate ${current ? "text-accent" : "text-bright"}`}>
                            {formatFolderName(name)}
                          </span>
                          {parent && <span className="block truncate text-xs text-dim">{parent}</span>}
                        </span>
                      </button>
                      {!current && (
                        <button
                          type="button"
                          onClick={() => onRemoveRecent(path)}
                          aria-label={`${name} を履歴から外す`}
                          title="履歴から外す"
                          className="shrink-0 px-1.5 py-1 text-dim hover:text-bright cursor-pointer"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
                {others.length === 0 && (
                  <p className="border-t border-line/60 px-2 py-1.5 text-xs text-dim">ほかに最近開いたフォルダはありません</p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
