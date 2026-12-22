import { useEffect, useRef } from "react";

interface Props {
  reasons: string[];
  onCancel(): void;
  onConfirm(): void;
}

/** 書きかけノートや保存失敗・競合があるときにウィンドウ終了を止める確認ダイアログ */
export function CloseConfirmDialog({ reasons, onCancel, onConfirm }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        // 背面に別のモーダルが開いていても、この終了確認ダイアログだけを閉じる
        e.preventDefault();
        e.stopImmediatePropagation();
        onCancel();
      } else if (e.key === "Tab") {
        e.preventDefault();
        const next = document.activeElement === cancelRef.current ? confirmRef.current : cancelRef.current;
        next?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="アプリを閉じる確認"
        className="w-full max-w-xl border border-line bg-bg"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="border-b border-line px-3 py-1.5 text-warn">[!] 確認してから閉じてください</div>
        <div className="px-3 py-3">
          <ul className="list-disc space-y-1 pl-5 text-fg">
            {reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-3 py-1.5">
          <button ref={cancelRef} type="button" onClick={onCancel} className="btn">
            戻って確認する
          </button>
          <button ref={confirmRef} type="button" onClick={onConfirm} className="btn text-warn">
            このまま閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
