import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { AnchorStatus } from "../lib/anchor";
import {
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
  levelOf,
  levelText,
  type NoteFields,
  type TaskKind,
} from "../lib/noteMeta";
import { locationLabel } from "../lib/noteViews";
import type { Note } from "../lib/notesFile";
import { MathText } from "./MathText";
import { NoteEditor } from "./NoteEditor";
import { fmtNoteDate, KIND_CARD_BORDER, KIND_STYLE, PlaceLine, PRIORITY_STYLE, Quote, type NoteView } from "./notePanelParts";

const STATUS_TAG: Record<AnchorStatus, { label: string; title: string } | null> = {
  ok: null,
  moved: { label: "MOVED", title: "資料の変更で位置がずれていたため、文脈から再アンカーしました" },
  fuzzy: { label: "FUZZY", title: "引用した内容自体が書き換わっています。推定した箇所を表示しています" },
  orphaned: { label: "LOST", title: "資料から該当箇所が見つかりません" },
};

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

export function NoteCard(props: {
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
        <span className="ml-auto">{fmtNoteDate(note.createdAt)}</span>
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

      {note.updatedAt !== note.createdAt && <div className="text-dim">updated {fmtNoteDate(note.updatedAt)}</div>}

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
