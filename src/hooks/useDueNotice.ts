import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { collectBoard, dueAlert, dueAlertMessage } from "../lib/board";

/**
 * フォルダを開いたときの期限前の通知（期限切れ・今日・明日が期限の宿題・質問・リスクの件数）。
 * 無ければ・閉じたら null
 */
export function useDueNotice(root: string | null) {
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setNotice(null);
    if (!root) return;
    let alive = true;
    api
      .listAllNotes(root)
      .then((entries) => {
        if (alive) setNotice(dueAlertMessage(dueAlert(collectBoard(entries, null).items, new Date())));
      })
      .catch(() => {
        /* 通知だけなので、読めなくても何もしない */
      });
    return () => {
      alive = false;
    };
  }, [root]);

  return { notice, dismiss: () => setNotice(null) };
}
