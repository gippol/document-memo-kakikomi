import { useCallback, useMemo, useState } from "react";
import type { NoteFilter, NoteView, SortMode } from "../components/NotesPanel";
import { countByFilter, filterNoteViews, matchesFilter, sortNoteViews } from "../lib/noteViews";
import type { Note } from "../lib/notesFile";
import { inSession, listSessions } from "../lib/session";

/** 一覧で隠れているかを決める項目（絞り込みは種類・完了、回は作成日） */
type Shown = Pick<Note, "kind" | "done" | "createdAt">;

/**
 * ノート一覧の状態: 選んでいるノート・並べ方・絞り込み・会議の回と、それで絞った一覧。
 * ハイライト・ボード・取り消しから選んだノートが一覧で隠れていたら、絞り込みと回を外して見せる（focus）。
 */
export function useNoteList(views: NoteView[]) {
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 増やすと、選んでいるノートまで一覧をスクロールして目立たせる */
  const [focusTick, setFocusTick] = useState(0);
  const [sortMode, setSortMode] = useState<SortMode>("position");
  const [filter, setFilter] = useState<NoteFilter>("all");
  /** 一覧に出す会議の回（ノートの作成日）。null はすべての回 */
  const [session, setSession] = useState<string | null>(null);

  const sessions = useMemo(() => listSessions(views.map((v) => v.note)), [views]);
  const sessionViews = useMemo(() => views.filter((v) => inSession(v.note, session)), [views, session]);
  const sortedViews = useMemo(() => sortNoteViews(filterNoteViews(sessionViews, filter), sortMode), [sessionViews, filter, sortMode]);
  const counts = useMemo(() => countByFilter(sessionViews), [sessionViews]);

  /**
   * ノートが一覧で隠れていたら見えるようにする。絞り込みは「全部」に、回は otherSession に切り替える
   * （既定はすべての回。追加したノートは今日の回に切り替えたいので渡せるようにしてある）
   */
  const unhide = useCallback(
    (note: Shown, otherSession: string | null = null) => {
      if (!matchesFilter(note, filter)) setFilter("all");
      if (!inSession(note, session)) setSession(otherSession);
    },
    [filter, session],
  );

  /** ノートを選び、一覧でその位置までスクロールする（隠れていれば見えるようにする） */
  const focus = useCallback(
    (note: Shown & { id: string }) => {
      unhide(note);
      setActiveId(note.id);
      setFocusTick((n) => n + 1);
    },
    [unhide],
  );

  /** 資料を替えたとき: 選択を外し、すべての回に戻す（回は資料ごとに違う） */
  const reset = useCallback(() => {
    setActiveId(null);
    setSession(null);
  }, []);

  return {
    activeId,
    setActiveId,
    focusTick,
    sortMode,
    setSortMode,
    filter,
    setFilter,
    session,
    setSession,
    sessions,
    sortedViews,
    counts,
    unhide,
    focus,
    reset,
  };
}
