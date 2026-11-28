import { useEffect, useState } from "react";
import type { NoteView } from "../components/NotesPanel";

/**
 * ほかの資料のノートへの移動（ボード・台帳の項目を押したとき）。
 * 資料を開いてアンカーを解決できるようになる（ready）まで待ち、そのノートの view を onArrive に渡す。
 */
export function usePendingJump(opts: {
  currentPath: string | null;
  /** 開いている資料のアンカーを解決できるか（表示テキストができたか） */
  ready: boolean;
  views: NoteView[];
  onArrive(view: NoteView): void;
}) {
  const { currentPath, ready, views, onArrive } = opts;
  const [pending, setPending] = useState<{ path: string; id: string } | null>(null);

  useEffect(() => {
    if (!pending || pending.path !== currentPath || !ready) return;
    setPending(null);
    const v = views.find((x) => x.note.id === pending.id);
    if (v) onArrive(v);
    // 飛ぶのは資料の準備ができたときだけ。onArrive（絞り込み・回）が変わっても飛び直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, currentPath, ready, views]);

  return {
    /** path の資料を開いた後で id のノートへ移動する（資料を開くのは呼ぶ側） */
    request: (path: string, id: string) => setPending({ path, id }),
    cancel: () => setPending(null),
  };
}
