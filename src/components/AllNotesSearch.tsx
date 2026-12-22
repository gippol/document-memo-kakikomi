import { useMemo, useState } from "react";
import { itemText, type FolderNote } from "../lib/board";
import { oneLine } from "../lib/minutes";
import { DONE_LABEL, KIND_LABEL, NOTE_KINDS, hasTask } from "../lib/noteMeta";
import {
  countFolderNotes,
  filterFolderNotes,
  matchedInQuoteOnly,
  searchFolderNotes,
  searchResultsMarkdown,
  sortFolderNotes,
  type AllNotesData,
  type SearchSort,
} from "../lib/noteSearch";
import { kindOf } from "../lib/noteViews";
import { sessionOf } from "../lib/session";
import { BoardFooter, BoardRow, NoteLineText, SourceCell } from "./BoardParts";
import { KIND_STYLE, KindDot, type NoteFilter } from "./NotesPanel";

interface Props {
  /** 読み込み中は null */
  data: AllNotesData | null;
  today: Date;
  onJump(item: FolderNote): void;
}

const INPUT = "border border-dim bg-bg px-1 text-bright caret-bright outline-none placeholder:text-dim focus:border-fg";

const FILTERS: [NoteFilter, string][] = [
  ["all", "全部"],
  ...NOTE_KINDS.filter((k) => k !== "memo").map((k): [NoteFilter, string] => [k, KIND_LABEL[k]]),
  ["memo", KIND_LABEL.memo],
  ["open", "未完了"],
];

/**
 * フォルダ内の全ノート横断検索（メモ・決定・宿題・質問・リスク・暗記すべて対象）。
 * キーワード・種類で絞り込み、項目を押すとその資料の該当箇所へ移動する。
 */
export function AllNotesSearch({ data, today, onJump }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [order, setOrder] = useState<SearchSort>("newest");

  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = useMemo(() => countFolderNotes(items), [items]);
  const filtered = useMemo(() => filterFolderNotes(items, filter), [items, filter]);
  const hits = useMemo(() => sortFolderNotes(searchFolderNotes(filtered, query), order), [filtered, query, order]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-2 py-1">
        <label className="flex min-w-0 flex-1 items-center gap-1">
          <span className="text-dim">検索:</span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              // Esc は検索語があれば消すだけ（ダイアログは閉じない）
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="コメント・引用・@担当・書いた人・資料名・見出し（空白区切り）"
            aria-label="フォルダ内の全ノートを検索"
            className={`min-w-0 flex-1 ${INPUT}`}
          />
        </label>
        {query && (
          <button type="button" onClick={() => setQuery("")} className="btn shrink-0" title="検索語を消す (Esc)" aria-label="検索語を消す">
            x
          </button>
        )}
        <span className="text-dim">{query.trim() ? `${hits.length} / ${filtered.length}件` : `${filtered.length}件`}</span>
        <span className="text-dim">並べ方:</span>
        {(
          [
            ["newest", "新しい順"],
            ["oldest", "古い順"],
            ["doc", "資料順"],
          ] as const
        ).map(([m, label]) => (
          <button key={m} type="button" onClick={() => setOrder(m)} className={`btn ${order === m ? "on" : ""}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-line px-2 py-1">
        <span className="text-dim">種類:</span>
        {FILTERS.filter(([f]) => f === "all" || f === filter || counts[f] > 0).map(([f, label]) => (
          <button key={f} type="button" onClick={() => setFilter(f)} className={`btn ${filter === f ? "on" : ""}`}>
            {f !== "all" && f !== "open" && <KindDot kind={f} />}
            {label} {counts[f]}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-2 py-1">
        {!data && <p className="text-dim">読み込み中...</p>}
        {data && items.length === 0 && <p className="text-dim">このフォルダにはまだノートがありません</p>}
        {data && items.length > 0 && hits.length === 0 && (
          <p className="text-dim">{query.trim() ? `「${query.trim()}」に該当するノートはありません` : "該当するノートはありません"}</p>
        )}
        <ul>
          {hits.map((i) => {
            const kind = kindOf(i.note);
            const done = hasTask(kind) && !!i.note.done;
            const showQuote = matchedInQuoteOnly(i, query);
            return (
              <BoardRow
                key={`${i.docPath}#${i.note.id}`}
                item={i}
                onJump={onJump}
                extra={
                  showQuote ? (
                    <div className="truncate pl-[9ch] pr-1 text-xs text-dim" title={i.note.anchor.quote}>
                      引用: 「{oneLine(i.note.anchor.quote, 90)}」
                    </div>
                  ) : undefined
                }
              >
                <span className={`shrink-0 ${KIND_STYLE[kind]}`}>[{KIND_LABEL[kind]}]</span>
                {done && <span className="shrink-0 text-dim">[{DONE_LABEL[kind]}]</span>}
                <span className={`min-w-0 flex-1 truncate ${done ? "text-dim line-through" : "text-bright"}`} title={itemText(i)}>
                  <NoteLineText item={i} />
                </span>
                {i.note.assignee && <span className="shrink-0 text-fg">@{i.note.assignee}</span>}
                {i.note.author && (
                  <span className="max-w-[10ch] shrink-0 truncate text-dim" title={`書いた人: ${i.note.author}`}>
                    {i.note.author}
                  </span>
                )}
                <span className="w-[10ch] shrink-0 text-dim">{sessionOf(i.note)}</span>
                <SourceCell item={i} />
              </BoardRow>
            );
          })}
        </ul>
      </div>

      <BoardFooter
        hint="項目を押すと該当箇所へ移動します。Esc: 検索語を消す / 閉じる"
        disabled={!data}
        markdown={() => searchResultsMarkdown(hits, today, query, filter)}
      />
    </>
  );
}
