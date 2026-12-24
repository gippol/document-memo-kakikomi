import { Fragment, useEffect, useRef, useState } from "react";
import type { NoteTemplate } from "../lib/config";
import { KIND_LABEL, NOTE_KINDS, type NoteFields } from "../lib/noteMeta";
import type { Note } from "../lib/notesFile";
import type { PlaceOption } from "../lib/place";
import { sessionLabel, sessionOf, type SessionCount } from "../lib/session";
import { NoteCard } from "./NoteCard";
import { NoteEditor, PlaceDraft } from "./NoteEditor";
import { KIND_STYLE, KindDot, NOTE_INPUT_CLASS, PRIORITY_STYLE, Quote, type NoteFilter, type NoteTarget, type NoteView, type SortMode } from "./notePanelParts";
import { SessionSelect } from "./SessionSelect";

export { KIND_STYLE, KindDot, PRIORITY_STYLE };
export type { NoteFilter, NoteTarget, NoteView, SortMode };

interface Props {
  items: NoteView[];
  activeId: string | null;
  /** 値が変わるたびにアクティブカードへスクロール＆点滅 */
  focusTick: number;
  /** places があれば全体メモ（付け先の選択肢） */
  draft: { quote: string; places?: PlaceOption[] } | null;
  hasSelection: boolean;
  sortMode: SortMode;
  onSortMode(m: SortMode): void;
  filter: NoteFilter;
  onFilter(f: NoteFilter): void;
  /** 種類で絞り込む前の件数（回では絞り込んだ後） */
  counts: Record<NoteFilter, number>;
  /** この資料のノートのある会議の回（ノートの作成日）と件数 */
  sessions: SessionCount[];
  /** 選んでいる回（null はすべての回） */
  session: string | null;
  onSession(s: string | null): void;
  /** 一覧の検索語 */
  query: string;
  onQuery(q: string): void;
  onExportMinutes(): void;
  /** 勉強用のまとめノートを書き出す */
  onExportStudyNote(): void;
  onAddFromSelection(): void;
  onAddPlace(): void;
  canAddPlace: boolean;
  /** 全体メモに入れられるテンプレート（フォルダの設定ファイルから） */
  templates: NoteTemplate[];
  onDraftSave(fields: NoteFields, place?: PlaceOption): void;
  onDraftCancel(): void;
  onUpdate(id: string, fields: NoteFields): void;
  onToggleDone(id: string): void;
  onDelete(id: string): void;
  onJump(id: string): void;
  onReattach(id: string): void;
  /** 決定の置き換え元を選ぶ（決定事項の台帳を開く） / 外す */
  onPickSupersede(id: string): void;
  onClearSupersede(id: string): void;
  /** 直前に削除したノート（取り消せる間だけ表示する） */
  undo: { label: string } | null;
  onUndo(): void;
  onDismissUndo(): void;
  /** 赤シートで隠しているノートか / 赤シートの対象か / 見せる・隠すを切り替える（対象でなければ何もしない） */
  isHidden(note: Note): boolean;
  isSheetCovered(note: Note): boolean;
  onToggleSheet(note: Note): void;
  /** 既存ノートの編集欄を開いている件数が変わったとき（終了確認に使う） */
  onEditingChange?(editing: boolean): void;
}

/** 種類での絞り込み（メモは種類の付いたものの後） */
const FILTERS: [NoteFilter, string][] = [
  ["all", "全部"],
  ...NOTE_KINDS.filter((k) => k !== "memo").map((k): [NoteFilter, string] => [k, KIND_LABEL[k]]),
  ["memo", KIND_LABEL.memo],
  ["open", "未完了"],
];

export function NotesPanel(props: Props) {
  const { items, activeId, focusTick, draft, counts, sessions, session } = props;
  // 回が 1 つだけなら選ぶ必要がないので出さない
  const showSessions = sessions.length >= 2 || session !== null;
  const allSessionsTotal = sessions.reduce((n, s) => n + s.count, 0);
  // 新しい順ですべての回を出しているときは、回の区切りを入れる
  const sessionBreaks = props.sortMode === "timeline" && session === null && sessions.length >= 2;
  const today = new Date();
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const [flashId, setFlashId] = useState<string | null>(null);

  useEffect(() => {
    if (!activeId || focusTick === 0) return;
    cardRefs.current.get(activeId)?.scrollIntoView({ block: "nearest" });
    setFlashId(activeId);
    const t = setTimeout(() => setFlashId(null), 800);
    return () => clearTimeout(t);
  }, [activeId, focusTick]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-1 border-b border-line px-2 py-1">
        <span className="whitespace-nowrap text-bright">
          NOTES ({props.filter === "all" && !props.query.trim() ? counts.all : `${items.length}/${counts.all}`})
        </span>
        <button
          onClick={props.onExportMinutes}
          disabled={counts.all === 0}
          className="btn ml-auto"
          title="ノートから議事録（Markdown）を作り、コピー・保存します"
        >
          議事録
        </button>
        <button
          onClick={props.onExportStudyNote}
          disabled={counts.all === 0}
          className="btn"
          title="単元ごとに覚えること・大事なところ・わからなかったことをまとめた Markdown を作り、コピー・保存します"
        >
          まとめ
        </button>
        <span className="ml-[1ch] text-dim">sort:</span>
        {(
          [
            ["position", "位置"],
            ["timeline", "新しい順"],
            ["priority", "優先度"],
          ] as const
        ).map(([m, label]) => (
          <button key={m} onClick={() => props.onSortMode(m)} className={`btn ${props.sortMode === m ? "on" : ""}`}>
            {label}
          </button>
        ))}
      </div>

      {showSessions && (
        <div className="flex flex-wrap items-center gap-x-1 border-b border-line px-2 py-1">
          <SessionSelect sessions={sessions} value={session} onChange={props.onSession} total={allSessionsTotal} />
        </div>
      )}

      {counts.all > 0 && (
        <div className="flex flex-wrap items-center gap-x-1 border-b border-line px-2 py-1">
          <span className="text-dim">filter:</span>
          {/* 0 件の種類は出さない（選んでいるものは 0 件になっても残す） */}
          {FILTERS.filter(([f]) => f === "all" || f === props.filter || counts[f] > 0).map(([f, label]) => (
            <button key={f} onClick={() => props.onFilter(f)} className={`btn ${props.filter === f ? "on" : ""}`}>
              {f !== "all" && f !== "open" && <KindDot kind={f} />}
              {label} {counts[f]}
            </button>
          ))}
        </div>
      )}

      {(counts.all > 0 || props.query.length > 0) && (
        <div className="flex items-center gap-1 border-b border-line px-2 py-1">
          <span className="text-dim">検索:</span>
          <input
            value={props.query}
            onChange={(e) => props.onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && props.query) {
                e.preventDefault();
                e.stopPropagation();
                props.onQuery("");
              }
            }}
            placeholder="コメント・引用・@担当・見出し（空白区切り）"
            aria-label="ノートを検索"
            className={`min-w-0 flex-1 ${NOTE_INPUT_CLASS}`}
          />
          {props.query && (
            <button type="button" onClick={() => props.onQuery("")} className="btn shrink-0" title="検索語を消す (Esc)" aria-label="検索語を消す">
              x
            </button>
          )}
        </div>
      )}

      <div className="flex-1 overflow-auto">
        {draft && (
          <div className="border-b border-line border-l-2 border-l-[#b9d7f2] bg-panel px-2 py-2">
            <div className="text-[#b9d7f2]">{draft.places ? "+ 全体メモ" : "+ new note"}</div>
            {draft.places ? (
              <PlaceDraft places={draft.places} templates={props.templates} onSave={props.onDraftSave} onCancel={props.onDraftCancel} />
            ) : (
              <>
                <Quote text={draft.quote} />
                <NoteEditor initial={{ kind: "memo", comment: "" }} saveLabel="追加" onSave={props.onDraftSave} onCancel={props.onDraftCancel} />
              </>
            )}
          </div>
        )}
        {counts.all === 0 && !draft && session !== null && <p className="px-2 py-4 text-dim">-- この回のノートなし --</p>}
        {counts.all === 0 && !draft && session === null && (
          <p className="px-2 py-4 text-dim">
            -- ノートなし --
            <br />
            資料のテキスト（Excel はセル）を選択して Ctrl+M で追加
            <br />
            資料のどこにも付けないメモは Ctrl+Shift+M（全体メモ）
          </p>
        )}
        {counts.all > 0 && items.length === 0 && !draft && (
          <p className="px-2 py-4 text-dim">
            {props.query.trim() ? `-- 「${props.query.trim()}」に該当するノートなし --` : "-- 該当するノートなし --"}
          </p>
        )}
        {items.map((v, i) => (
          <Fragment key={v.note.id}>
            {sessionBreaks && (i === 0 || sessionOf(items[i - 1].note) !== sessionOf(v.note)) && (
              <div className="border-b border-line bg-panel px-2 py-0.5 text-dim">── {sessionLabel(sessionOf(v.note), today)} ──</div>
            )}
            <NoteCard
              view={v}
              active={v.note.id === activeId}
              flash={v.note.id === flashId}
              hasSelection={props.hasSelection}
              cardRef={(el) => {
                if (el) cardRefs.current.set(v.note.id, el);
                else cardRefs.current.delete(v.note.id);
              }}
              onUpdate={(f) => props.onUpdate(v.note.id, f)}
              onToggleDone={() => props.onToggleDone(v.note.id)}
              onDelete={() => props.onDelete(v.note.id)}
              onJump={() => props.onJump(v.note.id)}
              onReattach={() => props.onReattach(v.note.id)}
              onPickSupersede={() => props.onPickSupersede(v.note.id)}
              onClearSupersede={() => props.onClearSupersede(v.note.id)}
              hidden={props.isHidden(v.note)}
              sheetCovered={props.isSheetCovered(v.note)}
              onToggleSheet={() => props.onToggleSheet(v.note)}
              onEditingChange={props.onEditingChange}
            />
          </Fragment>
        ))}
      </div>

      {props.undo && (
        <div role="status" className="flex items-center gap-1 border-t border-line bg-panel px-2 py-1">
          <span className="min-w-0 flex-1 truncate" title={props.undo.label}>
            削除しました: <span className="text-bright">{props.undo.label}</span>
          </span>
          <button onClick={props.onUndo} className="btn shrink-0" title="削除したノートを元に戻します (Ctrl+Z)">
            元に戻す
          </button>
          <button onClick={props.onDismissUndo} className="btn shrink-0" title="閉じる（Ctrl+Z ではまだ戻せます）">
            x
          </button>
        </div>
      )}

      <div className="flex gap-1 border-t border-line px-2 py-1">
        <button
          onMouseDown={(e) => e.preventDefault()}
          onClick={props.onAddFromSelection}
          disabled={!props.hasSelection}
          className="btn flex-1"
        >
          + 選択範囲にノート
        </button>
        <button
          onClick={props.onAddPlace}
          disabled={!props.canAddPlace}
          className="btn flex-1"
          title="資料の文言を選ばずに、資料全体・いま見ているスライド・シート・見出しの節にメモを付けます (Ctrl+Shift+M)"
        >
          + 全体メモ
        </button>
      </div>
    </div>
  );
}
