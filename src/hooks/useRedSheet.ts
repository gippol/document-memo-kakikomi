import { useCallback, useState } from "react";
import type { NoteKind } from "../lib/noteMeta";
import { coveredBySheet, hiddenBySheet, toggleRevealed, type RedSheetMode } from "../lib/redSheet";

type SheetNote = { id: string; kind?: NoteKind };

/**
 * 赤シートの状態: 隠し方（off / all / memorize）と、クリックで見せたノート。
 * 隠し方を変えたとき・資料を替えたときは全部隠し直す。覚えておく必要は無いので保存しない
 */
export function useRedSheet(currentPath: string | null) {
  const [mode, setModeState] = useState<RedSheetMode>("off");
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [path, setPath] = useState(currentPath);
  if (path !== currentPath) {
    setPath(currentPath);
    setRevealed(new Set());
  }

  const isCovered = useCallback((n: SheetNote) => coveredBySheet(n, mode), [mode]);
  const isHidden = useCallback((n: SheetNote) => hiddenBySheet(n, mode, revealed), [mode, revealed]);

  return {
    mode,
    setMode: (m: RedSheetMode) => {
      setModeState(m);
      setRevealed(new Set());
    },
    isCovered,
    isHidden,
    /** 赤シートの対象なら、見せる・隠すを切り替える */
    toggle: (n: SheetNote) => {
      if (coveredBySheet(n, mode)) setRevealed((r) => toggleRevealed(r, n.id));
    },
    /** クリックで見せたものを全部隠し直す */
    hideAll: () => setRevealed(new Set()),
    revealedCount: revealed.size,
  };
}
