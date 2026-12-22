import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { AnchorLocation, AnchorStatus } from "../lib/anchor";
import { insertTemplate, type NoteTemplate } from "../lib/config";
import {
  applyShorthand,
  daysLate,
  DONE_LABEL,
  doneAtLabel,
  dueLabel,
  fieldsOf,
  formatDate,
  hasTask,
  isOverdue,
  KIND_LABEL,
  KINDS,
  LEVEL_LABEL,
  LEVEL_NAME,
  levelOf,
  levelText,
  NOTE_KINDS,
  normalizeFields,
  PRIORITIES,
  withKind,
  type NoteFields,
  type NoteKind,
  type Priority,
  type TaskKind,
} from "../lib/noteMeta";
import { locationLabel } from "../lib/noteViews";
import { MathText } from "./MathText";
import type { Note } from "../lib/notesFile";
import { placeLabel, type PlaceOption, type PlaceTarget } from "../lib/place";
import { sessionLabel, sessionOf, type SessionCount } from "../lib/session";
import type { CellRange } from "../lib/sheet";
import { SessionSelect } from "./SessionSelect";

/** ノートが現在の資料で指している範囲（全体メモはスライド・見出しの先頭、またはシート） */
export type NoteTarget = { kind: "text"; start: number; end: number } | { kind: "cell"; sheet: string; range: CellRange } | PlaceTarget;

export interface NoteView extends AnchorLocation {
  note: Note;
  status: AnchorStatus;
  /** 現在の資料の版と異なる版で作成されたノート */
  stale: boolean;
  /** 見つからない（orphaned）ときは null */
  target: NoteTarget | null;
  /** Excel: シート名とセル範囲（例: "予算!B3:D5"） */
  cell?: string;
  /** 「位置」順に並べるときのキー */
  sortKey: number;
  /** 全体メモの付け先（今の資料でのスライド番号・タイトル） */
  place?: PlaceOption;
}

export type SortMode = "position" | "timeline" | "priority";

/** 一覧の絞り込み。open: 未完了の宿題・未回答の質問 */
export type NoteFilter = "all" | "open" | NoteKind;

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

const STATUS_TAG: Record<AnchorStatus, { label: string; title: string } | null> = {
  ok: null,
  moved: { label: "MOVED", title: "資料の変更で位置がずれていたため、文脈から再アンカーしました" },
  fuzzy: { label: "FUZZY", title: "引用した内容自体が書き換わっています。推定した箇所を表示しています" },
  orphaned: { label: "LOST", title: "資料から該当箇所が見つかりません" },
};

/** 種類ごとの文字色（紙側のハイライト色と対応） */
export const KIND_STYLE: Record<NoteKind, string> = {
  memo: "text-kind-memo",
  decision: "text-kind-decision",
  action: "text-kind-action",
  question: "text-kind-question",
  risk: "text-kind-risk",
  memorize: "text-kind-memorize",
};

/** 種類ごとの色チップ（フィルタ・種類ボタン用） */
const KIND_BG: Record<NoteKind, string> = {
  memo: "bg-kind-memo",
  decision: "bg-kind-decision",
  action: "bg-kind-action",
  question: "bg-kind-question",
  risk: "bg-kind-risk",
  memorize: "bg-kind-memorize",
};

/** カード左辺の種類カラー（非アクティブ時。アクティブ時は橙を優先する） */
const KIND_CARD_BORDER: Record<NoteKind, string> = {
  memo: "border-l-kind-memo/45",
  decision: "border-l-kind-decision/75",
  action: "border-l-kind-action/75",
  question: "border-l-kind-question/75",
  risk: "border-l-kind-risk/75",
  memorize: "border-l-kind-memorize/75",
};

/** 引用ブロック左辺の種類カラー */
const KIND_QUOTE_BORDER: Record<NoteKind, string> = {
  memo: "border-kind-memo/70",
  decision: "border-kind-decision/70",
  action: "border-kind-action/70",
  question: "border-kind-question/70",
  risk: "border-kind-risk/70",
  memorize: "border-kind-memorize/70",
};

/** 種類の色を示す小さな四角（反転した .btn.on の上でも見えるよう薄い縁を付ける） */
export function KindDot({ kind }: { kind: NoteKind }) {
  return <span aria-hidden="true" className={`mr-[0.4ch] inline-block h-[0.65em] w-[0.65em] align-middle border border-bg/40 ${KIND_BG[kind]}`} />;
}

/** 優先度の文字色（高は目立たせ、低は控えめに） */
export const PRIORITY_STYLE: Record<Priority, string> = {
  high: "text-warn",
  medium: "text-fg",
  low: "text-dim",
};

/** 種類での絞り込み（メモは種類の付いたものの後） */
const FILTERS: [NoteFilter, string][] = [
  ["all", "全部"],
  ...NOTE_KINDS.filter((k) => k !== "memo").map((k): [NoteFilter, string] => [k, KIND_LABEL[k]]),
  ["memo", KIND_LABEL.memo],
  ["open", "未完了"],
];

function fmt(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const SHORTHAND_HINT = "Ctrl+Enter: 保存 / Esc: キャンセル\n先頭に /決 /宿 /質 /リ /暗 /メ で種類、@担当 !12/1 /高 で担当者・期限・優先度（リスクの影響は /大 /中 /小）";

const INPUT = "border border-dim bg-bg px-1 text-bright caret-bright outline-none placeholder:text-dim focus:border-fg";

function NoteEditor(props: {
  initial: NoteFields;
  onSave(v: NoteFields): void;
  onCancel(): void;
  saveLabel: string;
  /** あれば「テンプレート」のボタンを出す（全体メモ） */
  templates?: NoteTemplate[];
}) {
  const [fields, setFields] = useState<NoteFields>(props.initial);
  const set = (patch: Partial<NoteFields>) => setFields((f) => ({ ...f, ...patch }));
  const textRef = useRef<HTMLTextAreaElement>(null);
  /** テンプレートを入れた後にカーソルを置く位置（描画し直してから置く） */
  const [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    const el = textRef.current;
    if (cursor === null || !el) return;
    el.focus();
    el.setSelectionRange(cursor, cursor);
    setCursor(null);
  }, [cursor]);
  const applyTemplate = (t: NoteTemplate) => {
    const r = insertTemplate(fields.comment, t.text);
    set({ comment: r.comment });
    setCursor(r.cursor);
  };
  const save = () => props.onSave(normalizeFields(applyShorthand(fields, new Date())));
  const today = new Date();
  const parsedShorthand = applyShorthand(fields, today);
  const shorthandPreview = parsedShorthand !== fields ? normalizeFields(parsedShorthand) : null;
  const previewLevel = shorthandPreview ? levelText(shorthandPreview) : null;
  const previewComment = shorthandPreview?.comment.trim().split(/\r?\n/, 1)[0] ?? "";
  /** 重み付けの欄（宿題・質問は優先度、リスクは影響） */
  const level = hasTask(fields.kind) ? KINDS[fields.kind].task.level : "priority";
  // 種類のボタン・担当者・期限の欄にいても Ctrl+Enter / Esc が効くよう、まとめて受ける
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      props.onCancel();
    }
  };
  return (
    <div className="mt-1" onKeyDown={onKeyDown}>
      <div className="mb-1 flex flex-wrap items-center gap-x-1">
        {NOTE_KINDS.map((k) => (
          <button key={k} type="button" onClick={() => setFields((f) => withKind(f, k))} className={`btn ${fields.kind === k ? "on" : ""}`}>
            <KindDot kind={k} />
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {props.templates && props.templates.length > 0 && (
        <div className="mb-1 flex flex-wrap items-center gap-x-1">
          <span className="text-dim">テンプレート:</span>
          {props.templates.map((t, i) => (
            <button key={i} type="button" onClick={() => applyTemplate(t)} className="btn" title={t.text}>
              {t.name}
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={textRef}
        autoFocus
        value={fields.comment}
        onChange={(e) => set({ comment: e.target.value })}
        // テンプレートなど行の多いコメントも全部見えるよう、行数に合わせて広げる（12 行まで）
        rows={Math.min(12, Math.max(4, fields.comment.split("\n").length))}
        placeholder={SHORTHAND_HINT}
        className={`w-full resize-y p-1 ${INPUT}`}
      />
      {shorthandPreview && (
        <div className="mb-1 flex flex-wrap items-center gap-x-[1ch] bg-bg px-1 py-0.5 text-xs text-dim" aria-live="polite">
          <span>記法 →</span>
          <span className={KIND_STYLE[shorthandPreview.kind]}>[{KIND_LABEL[shorthandPreview.kind]}]</span>
          {previewLevel && (
            <span className={PRIORITY_STYLE[levelOf(shorthandPreview)!]}>
              {previewLevel.name}:{previewLevel.value}
            </span>
          )}
          {shorthandPreview.assignee && <span className="text-fg">@{shorthandPreview.assignee}</span>}
          {shorthandPreview.due && <span className="text-fg">〜{dueLabel(shorthandPreview.due, today)}</span>}
          {previewComment && (
            <span className="min-w-0 truncate text-dim" title={shorthandPreview.comment}>
              「{previewComment}」
            </span>
          )}
        </div>
      )}
      {hasTask(fields.kind) && (
        <div className="flex flex-wrap items-center gap-x-[2ch] gap-y-1">
          <label className="flex items-center gap-1 text-dim">
            {KINDS[fields.kind].task.assigneeLabel}
            <input
              value={fields.assignee ?? ""}
              onChange={(e) => set({ assignee: e.target.value })}
              placeholder="名前"
              className={`w-[12ch] ${INPUT}`}
            />
          </label>
          <label className="flex items-center gap-1 text-dim">
            期限
            <input
              type="date"
              value={fields.due ?? ""}
              onChange={(e) => set({ due: e.target.value || undefined })}
              className={`[color-scheme:dark] ${INPUT}`}
            />
          </label>
          <span className="flex items-center gap-1 text-dim">
            {LEVEL_NAME[level]}
            {([undefined, ...PRIORITIES] as const).map((p) => (
              <button
                key={p ?? "none"}
                type="button"
                onClick={() => set({ [level]: p })}
                className={`btn ${fields[level] === p ? "on" : ""}`}
              >
                {p ? LEVEL_LABEL[level][p] : "なし"}
              </button>
            ))}
          </span>
        </div>
      )}
      <div className="mt-1 flex justify-end gap-1">
        <button onClick={props.onCancel} className="btn">
          キャンセル
        </button>
        <button onClick={save} className="btn">
          {props.saveLabel}
        </button>
      </div>
    </div>
  );
}

/** 全体メモの付け先 */
function PlaceLine({ place }: { place: PlaceOption }) {
  return <div className="mt-1 text-dim">◇ {placeLabel(place)}</div>;
}

/** 全体メモの書き始め: 付け先を選んでから書く（既定はいま見ている場所） */
function PlaceDraft(props: {
  places: PlaceOption[];
  templates: NoteTemplate[];
  onSave(fields: NoteFields, place: PlaceOption): void;
  onCancel(): void;
}) {
  const [idx, setIdx] = useState(props.places.length - 1);
  useEffect(() => {
    setIdx(props.places.length - 1);
  }, [props.places]);
  const safeIdx = Math.max(0, Math.min(idx, props.places.length - 1));
  return (
    <>
      <div className="mt-1 flex flex-wrap items-center gap-x-1">
        <span className="text-dim">付け先:</span>
        {props.places.map((p, i) => (
          <button key={i} type="button" onClick={() => setIdx(i)} className={`btn ${i === safeIdx ? "on" : ""}`}>
            {placeLabel(p)}
          </button>
        ))}
      </div>
      <NoteEditor
        initial={{ kind: "memo", comment: "" }}
        saveLabel="追加"
        templates={props.templates}
        onSave={(f) => props.onSave(f, props.places[safeIdx])}
        onCancel={props.onCancel}
      />
    </>
  );
}

/** 引用した文言。赤シートで隠しているときは赤い帯（クリックで見る）。見せているものはクリックで隠し直せる */
function Quote({
  text,
  kind,
  hidden = false,
  sheetCovered = false,
  onToggleSheet,
}: {
  text: string;
  kind?: NoteKind;
  hidden?: boolean;
  sheetCovered?: boolean;
  onToggleSheet?(): void;
}) {
  if (hidden) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSheet?.();
        }}
        className="mt-1 block w-full border-l-2 border-sheet pl-[1ch] text-left"
        title="赤シートで隠しています。クリックで見る"
      >
        <span className="inline-block h-[1.2em] w-full max-w-[24ch] bg-sheet align-middle" />
      </button>
    );
  }
  const border = kind ? KIND_QUOTE_BORDER[kind] : "border-[#b9d7f2]/70";
  return (
    <div
      className={`mt-1 line-clamp-3 whitespace-pre-line border-l-2 ${border} pl-[1ch] text-dim ${sheetCovered ? "cursor-pointer" : ""}`}
      title={sheetCovered ? "クリックで赤シートで隠し直す" : undefined}
      onClick={
        sheetCovered
          ? (e) => {
              e.stopPropagation();
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
              onToggleSheet?.();
            }
          : undefined
      }
    >
      {text}
    </div>
  );
}

/** 宿題・質問・リスクの状態・担当者・期限 */
function TaskLine({ note, kind }: { note: Note; kind: TaskKind }) {
  const today = new Date();
  const overdue = isOverdue({ ...note, kind }, today);
  const dueToday = !note.done && note.due === formatDate(today);
  const doneOn = note.done ? doneAtLabel(note.doneAt, today) : null;
  const late = note.done ? daysLate(note.due, note.doneAt) : 0;
  const level = levelText(note);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-[1ch]">
      <span className={note.done ? "text-dim" : overdue ? "text-warn" : "text-bright"}>
        [{note.done ? "x" : " "}] {note.done ? DONE_LABEL[kind] : KINDS[kind].task.openLabel}
        {doneOn && ` ${doneOn}`}
        {note.done && note.doneBy && ` (${note.doneBy})`}
      </span>
      {late > 0 && <span className="text-warn">{late}日遅れ</span>}
      {level && (
        <span className={PRIORITY_STYLE[levelOf(note)!]}>
          {level.name}:{level.value}
        </span>
      )}
      {note.assignee && <span className="text-fg">@{note.assignee}</span>}
      {note.due && (
        <span className={overdue ? "text-warn" : dueToday ? "text-accent" : "text-fg"}>
          〜{dueLabel(note.due, today)}
          {overdue && " 期限切れ"}
          {dueToday && " 今日"}
        </span>
      )}
    </div>
  );
}

function NoteCard(props: {
  view: NoteView;
  active: boolean;
  flash: boolean;
  hasSelection: boolean;
  cardRef(el: HTMLDivElement | null): void;
  onUpdate(fields: NoteFields): void;
  onToggleDone(): void;
  onDelete(): void;
  onJump(): void;
  onReattach(): void;
  onPickSupersede(): void;
  onClearSupersede(): void;
  /** 赤シートで引用を隠す / 赤シートの対象か */
  hidden: boolean;
  sheetCovered: boolean;
  onToggleSheet(): void;
  onEditingChange?(editing: boolean): void;
}) {
  const { view, active, onEditingChange } = props;
  const { note } = view;
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);
  const confirmYesRef = useRef<HTMLButtonElement>(null);
  const wasConfirmingRef = useRef(false);
  const onEditingRef = useRef(onEditingChange);
  onEditingRef.current = onEditingChange;
  useEffect(() => {
    if (!editing) return;
    onEditingRef.current?.(true);
    return () => onEditingRef.current?.(false);
  }, [editing]);
  useEffect(() => {
    if (confirmDelete) {
      wasConfirmingRef.current = true;
      confirmYesRef.current?.focus();
    } else if (wasConfirmingRef.current) {
      wasConfirmingRef.current = false;
      deleteBtnRef.current?.focus();
    }
  }, [confirmDelete]);
  const tag = STATUS_TAG[view.status];
  const kind = note.kind ?? "memo";
  const canClickJump = !editing && !confirmDelete && !!view.target;

  const onCardClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!canClickJump || e.detail > 1) return;
    if ((e.target as Element).closest("button, a, input, textarea, select, label")) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
    props.onJump();
  };

  return (
    <div
      ref={props.cardRef}
      onClick={onCardClick}
      className={`border-b border-line border-l-2 px-2 py-2 ${active ? "border-l-accent bg-panel" : KIND_CARD_BORDER[kind]} ${
        canClickJump ? (active ? "cursor-pointer" : "cursor-pointer hover:bg-panel/60") : ""
      } ${props.flash ? "card-flash" : ""}`}
    >
      {/* 狭いときは ID を省略して、種類・位置・日時は折り返さない */}
      <div className="flex gap-[1ch] whitespace-nowrap text-dim [&>*]:shrink-0">
        <span className={active ? "text-accent" : ""}>{active ? ">" : " "}</span>
        {kind !== "memo" && <span className={KIND_STYLE[kind]}>[{KIND_LABEL[kind]}]</span>}
        <span className="!shrink min-w-0 truncate text-accent" title={note.id}>
          {note.id}
        </span>
        <span>{locationLabel(view) ?? "---"}</span>
        {tag && (
          <span className={view.status === "moved" ? "text-accent" : "text-warn"} title={tag.title}>
            [{tag.label}]
          </span>
        )}
        {view.stale && view.status === "ok" && <span title="ノート作成後に資料が更新されています">[OLD]</span>}
        <span className="ml-auto">{fmt(note.createdAt)}</span>
        {note.author && (
          // 名前は ID より大事なので縮めない（ID が先に省略される）。長い名前だけ 12 文字で切る
          <span className="max-w-[12ch] truncate text-fg" title={`書いた人: ${note.author}`}>
            {note.author}
          </span>
        )}
      </div>
      {/* 全体メモは付け先の行（◇）に見出し・スライドを出すので繰り返さない */}
      {view.heading && view.status !== "orphaned" && !view.place && (
        <div className="truncate text-dim" title={view.heading}>
          § {view.heading}
        </div>
      )}
      {view.place ? (
        <PlaceLine place={view.place} />
      ) : (
        <Quote text={note.anchor.quote} kind={kind} hidden={props.hidden} sheetCovered={props.sheetCovered} onToggleSheet={props.onToggleSheet} />
      )}

      {editing ? (
        <NoteEditor
          initial={fieldsOf(note)}
          saveLabel="更新"
          onCancel={() => setEditing(false)}
          onSave={(v) => {
            props.onUpdate(v);
            setEditing(false);
          }}
        />
      ) : (
        <>
          {hasTask(kind) && <TaskLine note={note} kind={kind} />}
          <p
            className={`mt-1 cursor-text whitespace-pre-wrap ${note.done ? "text-dim line-through" : "text-fg"}`}
            onDoubleClick={() => {
              setConfirmDelete(false);
              setEditing(true);
            }}
            title="ダブルクリックで編集"
          >
            {note.comment ? <MathText text={note.comment} /> : <span className="text-dim">(コメントなし)</span>}
          </p>
        </>
      )}

      {kind === "decision" && note.supersedes && !editing && (
        <div className="mt-1 flex items-baseline gap-x-[1ch] text-dim">
          <span className="shrink-0">← 置き換え元:</span>
          <span className="min-w-0 flex-1 truncate" title={note.supersedes.text}>
            {note.supersedes.text || "（内容不明）"}
          </span>
          <button onClick={props.onClearSupersede} className="btn shrink-0" title="置き換え元へのリンクを外します">
            解除
          </button>
        </div>
      )}

      {note.updatedAt !== note.createdAt && <div className="text-dim">updated {fmt(note.updatedAt)}</div>}

      {!editing && (
        <div
          className="mt-1 flex flex-wrap items-center gap-x-1"
          onKeyDown={
            confirmDelete
              ? (e) => {
                  if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
                  const k = e.key.toLowerCase();
                  if (k === "y") {
                    e.preventDefault();
                    e.stopPropagation();
                    props.onDelete();
                  } else if (k === "n" || e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setConfirmDelete(false);
                  }
                }
              : undefined
          }
        >
          {confirmDelete ? (
            <>
              <span className="text-warn">削除しますか? (y/n)</span>
              <button ref={confirmYesRef} type="button" onClick={props.onDelete} className="btn text-warn" title="削除を実行 (y)">
                y
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="btn" title="キャンセル (n / Esc)">
                n
              </button>
            </>
          ) : (
            <>
              {hasTask(kind) && (
                <button type="button" onClick={props.onToggleDone} className="btn">
                  {note.done ? `${KINDS[kind].task.openLabel}に戻す` : `${DONE_LABEL[kind]}にする`}
                </button>
              )}
              <button type="button" onClick={() => setEditing(true)} className="btn">
                編集
              </button>
              <button ref={deleteBtnRef} type="button" onClick={() => setConfirmDelete(true)} className="btn">
                削除
              </button>
              <button type="button" onClick={props.onJump} disabled={!view.target} className="btn">
                ジャンプ
              </button>
              {kind === "decision" && (
                <button
                  type="button"
                  onClick={props.onPickSupersede}
                  className="btn"
                  title="決定を変えたとき、前の決定をフォルダ全体の決定事項から選んでリンクします（経緯を追えるように）"
                >
                  {note.supersedes ? "置き換え元を変更" : "置き換え元…"}
                </button>
              )}
              {(view.status !== "ok" || view.stale) && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={props.onReattach}
                  disabled={!props.hasSelection}
                  title={props.hasSelection ? "現在の選択範囲にこのノートを付け直します" : "資料上でテキスト（Excel はセル）を選択すると付け直せます"}
                  className="btn"
                >
                  付け直す
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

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
            className={`min-w-0 flex-1 ${INPUT}`}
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
