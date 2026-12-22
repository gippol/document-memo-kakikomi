import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";

export interface CloseCheckState {
  /** 下書きや既存ノートの編集欄を開いているか */
  hasUnsavedDraft: boolean;
  /** 未解決の保存エラー */
  saveError: string | null;
  /** 未確認の外部変更との競合通知 */
  conflictNotice: string | null;
}

/** ウィンドウを閉じるのを止めて確認すべき理由の一覧を返す（空ならそのまま閉じてよい） */
export function closeReasons(s: CloseCheckState): string[] {
  const reasons: string[] = [];
  if (s.saveError) {
    reasons.push(`ノートの保存に失敗しています（${s.saveError}）`);
  }
  if (s.conflictNotice) {
    reasons.push("ノートファイルが外部で変更されたため、編集を別ファイルに退避しました。上部の案内を確認してください");
  }
  if (s.hasUnsavedDraft) {
    reasons.push("書きかけのノートがあります。このまま閉じると入力中の内容は失われます");
  }
  return reasons;
}

export interface CloseWindowAdapter {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
  destroy(): Promise<void>;
}

interface Options {
  /** 閉じる前に未保存の確定済み編集をディスクへ書き出す */
  flushSave(): Promise<void>;
  /** flushSave 完了後に最新の終了保護状態を取得する */
  getState(): CloseCheckState;
  /** テスト用の差し替え口（省略時は Tauri の現在ウィンドウ） */
  windowAdapter?: CloseWindowAdapter;
}

/**
 * ウィンドウを閉じる前に未保存の編集を書き出し、書きかけノートや保存失敗・競合がある場合は
 * 終了を止めて確認ダイアログを表示する。
 */
export function useCloseGuard({ flushSave, getState, windowAdapter }: Options) {
  const [reasons, setReasons] = useState<string[] | null>(null);
  const reasonsRef = useRef<string[] | null>(null);
  reasonsRef.current = reasons;
  const checkingRef = useRef(false);
  const closingRef = useRef(false);
  const flushRef = useRef(flushSave);
  flushRef.current = flushSave;
  const getStateRef = useRef(getState);
  getStateRef.current = getState;
  const adapterRef = useRef(windowAdapter);
  adapterRef.current = windowAdapter;

  useEffect(() => {
    let alive = true;
    const win: CloseWindowAdapter = adapterRef.current ?? getCurrentWindow();
    const un = win.onCloseRequested(async (event) => {
      if (!alive) return;
      // すでに確認ダイアログを表示中・確認処理中なら二重に閉じない
      if (checkingRef.current || reasonsRef.current) {
        event.preventDefault();
        return;
      }
      checkingRef.current = true;
      try {
        await flushRef.current();
        if (!alive) return;
        const found = closeReasons(getStateRef.current());
        if (found.length > 0) {
          event.preventDefault();
          reasonsRef.current = found;
          setReasons(found);
        }
      } finally {
        checkingRef.current = false;
      }
    });
    return () => {
      alive = false;
      void un.then((f) => f());
    };
  }, []);

  const cancelClose = useCallback(() => {
    reasonsRef.current = null;
    setReasons(null);
  }, []);

  const confirmClose = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    const win: CloseWindowAdapter = adapterRef.current ?? getCurrentWindow();
    reasonsRef.current = null;
    setReasons(null);
    try {
      await win.destroy();
    } finally {
      closingRef.current = false;
    }
  }, []);

  return {
    pendingReasons: reasons,
    cancelClose,
    confirmClose,
  };
}
