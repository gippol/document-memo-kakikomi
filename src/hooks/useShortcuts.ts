import { useEffect } from "react";

/** 文字を入力している欄か（そこでの Ctrl+Z は入力の取り消しに使う） */
export const isTextInput = (t: EventTarget | null) =>
  t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");

/**
 * 画面全体のキー操作。
 * - Ctrl+M: 選択範囲にノートを追加 / Ctrl+Shift+M: 全体メモ
 * - Ctrl+Shift+F: フォルダ内の全ノート横断検索
 * - Ctrl+Z: 最後に削除したノートを戻す（入力欄では入力の取り消しのまま。戻せる削除が無ければ何もしない）
 * - ?: ショートカット・記法の早見表を開く（入力欄以外）
 * ダイアログ（議事録・ボード・ヘルプなど）を開いている間は受けない（enabled: false）
 */
export function useShortcuts(opts: {
  enabled: boolean;
  canUndo: boolean;
  onUndo(): void;
  onAddNote(): void;
  onAddPlace(): void;
  onOpenSearch?(): void;
  onOpenHelp?(): void;
}) {
  const { enabled, canUndo, onUndo, onAddNote, onAddPlace, onOpenSearch, onOpenHelp } = opts;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
        if (isTextInput(e.target) || !canUndo) return;
        e.preventDefault();
        onUndo();
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === "m") {
        if (isTextInput(e.target)) return;
        e.preventDefault();
        if (e.shiftKey) onAddPlace();
        else onAddNote();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (!onOpenSearch) return;
        e.preventDefault();
        onOpenSearch();
        return;
      }
      if (!mod && !e.altKey && e.key === "?") {
        if (!onOpenHelp || isTextInput(e.target)) return;
        e.preventDefault();
        onOpenHelp();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, canUndo, onUndo, onAddNote, onAddPlace, onOpenSearch, onOpenHelp]);
}
