import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { insertTemplate, type NoteTemplate } from "../lib/config";
import {
  applyShorthand,
  dueLabel,
  hasTask,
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
} from "../lib/noteMeta";
import { placeLabel, type PlaceOption } from "../lib/place";
import { KIND_STYLE, KindDot, NOTE_INPUT_CLASS, PRIORITY_STYLE } from "./notePanelParts";

const SHORTHAND_HINT = "Ctrl+Enter: 保存 / Esc: キャンセル\n先頭に /決 /宿 /質 /リ /暗 /メ で種類、@担当 !12/1 /高 で担当者・期限・優先度（リスクの影響は /大 /中 /小）";

export function NoteEditor(props: {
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
        className={`w-full resize-y p-1 ${NOTE_INPUT_CLASS}`}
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
              className={`w-[12ch] ${NOTE_INPUT_CLASS}`}
            />
          </label>
          <label className="flex items-center gap-1 text-dim">
            期限
            <input
              type="date"
              value={fields.due ?? ""}
              onChange={(e) => set({ due: e.target.value || undefined })}
              className={`[color-scheme:dark] ${NOTE_INPUT_CLASS}`}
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

/** 全体メモの書き始め: 付け先を選んでから書く（既定はいま見ている場所） */
export function PlaceDraft(props: {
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
