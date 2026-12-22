import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  'input:not(:disabled):not([type="hidden"])',
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** コンテナ内で Tab 移動できる要素を DOM 順に返す */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const out: HTMLElement[] = [];
  for (const el of nodes) {
    if (el.hasAttribute("hidden") || el.closest("[hidden]")) continue;
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.tabIndex < 0) continue;
    out.push(el);
  }
  return out;
}

export interface ModalDialogOptions {
  containerRef: RefObject<HTMLElement | null>;
  onClose(): void;
  /** 最前面ダイアログ（終了確認など）で capture フェーズにキーを優先処理するか */
  capture?: boolean;
  /** Escape キーで閉じる処理を有効にするか（既定: true） */
  closeOnEscape?: boolean;
  /** 開いたときに最初にフォーカスする要素（未指定時は既存の autoFocus を尊重し、無ければ先頭要素） */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * モーダルダイアログ共通のアクセシビリティ制御:
 * - 開いたときの初期フォーカス設定
 * - Tab / Shift+Tab のフォーカストラップ
 * - Escape キーでの閉じる処理（内側要素で preventDefault された場合は尊重）
 * - 閉じたときに開く前の要素へフォーカス復帰
 */
export function useModalDialog({
  containerRef,
  onClose,
  capture = false,
  closeOnEscape = true,
  initialFocusRef,
}: ModalDialogOptions) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;

    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else if (container && !container.contains(document.activeElement)) {
      const first = getFocusableElements(container)[0];
      if (first) first.focus();
      else container.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;

      if (closeOnEscape && e.key === "Escape") {
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (capture) e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === "Tab") {
        if (e.defaultPrevented) return;
        const root = containerRef.current;
        if (!root) return;
        const focusables = getFocusableElements(root);
        if (capture) e.stopImmediatePropagation();
        if (focusables.length === 0) {
          e.preventDefault();
          root.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!active || !root.contains(active) || active === root) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, capture);
    return () => {
      window.removeEventListener("keydown", onKeyDown, capture);
      if (prevFocused && prevFocused.isConnected) {
        prevFocused.focus();
      }
    };
  }, [containerRef, capture, closeOnEscape, initialFocusRef]);
}
