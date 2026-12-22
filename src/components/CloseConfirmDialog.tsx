import { useRef } from "react";
import { useModalDialog } from "../hooks/useModalDialog";

interface Props {
  reasons: string[];
  onCancel(): void;
  onConfirm(): void;
}

/** 書きかけノートや保存失敗・競合があるときにウィンドウ終了を止める確認ダイアログ */
export function CloseConfirmDialog({ reasons, onCancel, onConfirm }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useModalDialog({ containerRef: dialogRef, onClose: onCancel, capture: true, initialFocusRef: cancelRef });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onCancel}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="アプリを閉じる確認"
        className="w-full max-w-xl border border-line bg-bg outline-none"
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
          <button type="button" onClick={onConfirm} className="btn text-warn">
            このまま閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
