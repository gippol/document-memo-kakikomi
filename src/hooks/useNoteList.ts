import { useCallback, useMemo, useState } from "react";
import type { NoteFilter, NoteView, SortMode } from "../components/NotesPanel";
import { countByFilter, filterNoteViews, matchesFilter, matchesNoteQuery, searchNoteViews, sortNoteViews, type SearchableNote } from "../lib/noteViews";
import type { Note } from "../lib/notesFile";
import { inSession, listSessions } from "../lib/session";

/** 一覧で隠れているかを決める項目（絞り込みは種類・完了、回は作成日、検索は内容や引用など） */
type Shown = Pick<Note, "kind" | "done" | "createdAt"> & SearchableNote;

/**
 * ノート一覧の状態: 選んでいるノート・並べ方・絞り込み・会議の回・検索語と、それで絞った一覧。
 * ハイライト・ボード・取り消しから選んだノートが一覧で隠れていたら、絞り込み・回・検索を外して見せる（focus）。
 */
export function useNoteList(views: NoteView[]) {
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 増やすと、選んでいるノートまで一覧をスクロールして目立たせる */
  const [focusTick, setFocusTick] = useState(0);
  const [sortMode, setSortMode] = useState<SortMode>("position");
  const [filter, setFilter] = useState<NoteFilter>("all");
  /** 一覧に出す会議の回（ノートの作成日）。null はすべての回 */
  const [session, setSession] = useState<string | null>(null);
  /** 一覧の絞り込み検索語 */
  const [query, setQuery] = useState("");

  const sessions = useMemo(() => listSessions(views.map((v) => v.note)), [views]);
  const sessionViews = useMemo(() => views.filter((v) => inSession(v.note, session)), [views, session]);
  const sortedViews = useMemo(
    () => sortNoteViews(searchNoteViews(filterNoteViews(sessionViews, filter), query), sortMode),
    [sessionViews, filter, query, sortMode],
  );
  const counts = useMemo(() => countByFilter(sessionViews), [sessionViews]);

  /**
   * ノートが一覧で隠れていたら見えるようにする。絞り込みは「全部」に、回は otherSession に切り替え、
   * 検索語に当てはまらないときは検索語も消す（既定の回はすべての回。追加したノートは今日の回に切り替えたいので渡せるようにしてある）
   */
  const unhide = useCallback(
    (note: Shown, otherSession: string | null = null) => {
      if (!matchesFilter(note, filter)) setFilter("all");
      if (!inSession(note, session)) setSession(otherSession);
      if (query.trim()) {
        const existing = note.id ? views.find((v) => v.note.id === note.id) : undefined;
        if (!matchesNoteQuery(note, query, existing)) setQuery("");
      }
    },
    [filter, session, query, views],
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

  /** 資料を替えたとき: 選択を外し、すべての回と検索を戻す（回・検索語は資料ごとに違う） */
  const reset = useCallback(() => {
    setActiveId(null);
    setSession(null);
    setQuery("");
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
    query,
    setQuery,
    sessions,
    sortedViews,
    counts,
    unhide,
    focus,
    reset,
  };
}
