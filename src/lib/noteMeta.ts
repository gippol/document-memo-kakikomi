/**
 * ノートの種類（決定事項・宿題・質問・リスク・暗記・メモ）と、宿題・質問・リスクの担当者・期限・優先度（リスクは影響）・完了状態。
 * ノートファイルでは任意のフィールドで、無いノートは「メモ」として扱う（古い版のアプリでも読める）。
 */

export type NoteKind = "memo" | "decision" | "action" | "question" | "risk" | "memorize";

/** 担当者・期限・優先度（リスクは影響）・完了状態を持てる種類 */
export type TaskKind = "action" | "question" | "risk";

/** 重み付けのフィールド。宿題・質問は優先度（高・中・低）、リスクは影響（大・中・小）。どちらか一方だけを持つ */
export type LevelField = "priority" | "impact";

/** 担当者・期限・優先度・完了状態を持てる種類の決まり */
interface TaskDef {
  /** 完了状態の呼び方（宿題は「完了」、質問は「回答済み」、リスクは「解消」） */
  doneLabel: string;
  /** 完了していない状態の呼び方（リスクは「対応中」） */
  openLabel: string;
  /** 編集欄の担当者の見出し */
  assigneeLabel: string;
  /** 未完了のものの呼び方（ボードの見出し） */
  openTitle: string;
  /** チェックリスト（ボード・Issue 用 Markdown）で内容の前に付ける文字 */
  listPrefix: string;
  /** 重み付けに使うフィールド */
  level: LevelField;
  /** 担当者が空なら「担当なし」に数える（質問は数えない） */
  needsAssignee: boolean;
}

interface KindDef {
  label: string;
  /** コメント先頭の記法 `/決` などの `/` の後（小文字で書く） */
  words: string[];
  /** 議事録で先頭に集めるときの節の見出し。無い種類（メモ）は資料の見出しごとにまとめる */
  minutesTitle?: string;
  /** 宿題・質問・リスクの決まり（メモ・決定は無い） */
  task?: TaskDef;
}

/**
 * 種類ごとの決まり。種類を足すときはここに 1 行足す（並び順が編集欄のボタン・議事録の節の順）。
 * 型で漏れを見つけられない所: 色（`index.css` の `::highlight(note-<種類>)`・`.cell-mark.kind-<種類>`）
 */
export const KINDS: Record<NoteKind, KindDef> & Record<TaskKind, { task: TaskDef }> = {
  memo: { label: "メモ", words: ["メ", "メモ", "memo"] },
  decision: { label: "決定", words: ["決", "決定", "決定事項", "d"], minutesTitle: "決定事項" },
  action: {
    label: "宿題",
    words: ["宿", "宿題", "todo", "a"],
    minutesTitle: "宿題",
    task: {
      doneLabel: "完了",
      openLabel: "未完了",
      assigneeLabel: "担当",
      openTitle: "未完了の宿題",
      listPrefix: "",
      level: "priority",
      needsAssignee: true,
    },
  },
  question: {
    label: "質問",
    words: ["質", "質問", "q"],
    minutesTitle: "質問",
    task: {
      doneLabel: "回答済み",
      openLabel: "未完了",
      assigneeLabel: "回答",
      openTitle: "未回答の質問",
      listPrefix: "質問: ",
      level: "priority",
      needsAssignee: false,
    },
  },
  risk: {
    label: "リスク",
    words: ["リ", "リスク", "risk", "r"],
    minutesTitle: "リスク",
    task: {
      doneLabel: "解消",
      openLabel: "対応中",
      assigneeLabel: "担当",
      openTitle: "未解消のリスク",
      listPrefix: "リスク: ",
      level: "impact",
      needsAssignee: true,
    },
  },
  /** 覚える語句。赤シート（暗記だけ隠す）で隠す */
  memorize: { label: "暗記", words: ["暗", "暗記", "memorize"], minutesTitle: "暗記" },
};

export const NOTE_KINDS = Object.keys(KINDS) as NoteKind[];

export const KIND_LABEL = Object.fromEntries(NOTE_KINDS.map((k) => [k, KINDS[k].label])) as Record<NoteKind, string>;

/** 担当者・期限・完了状態を持てる種類か */
export function hasTask(kind: NoteKind): kind is TaskKind {
  return KINDS[kind].task !== undefined;
}

export const TASK_KINDS: TaskKind[] = NOTE_KINDS.filter(hasTask);

/** 完了状態の表示（宿題は「完了」、質問は「回答済み」、リスクは「解消」） */
export const DONE_LABEL = Object.fromEntries(TASK_KINDS.map((k) => [k, KINDS[k].task.doneLabel])) as Record<TaskKind, string>;

/** 宿題・質問の優先度・リスクの影響。無いときは「なし」（並べ替えでは中と同じ扱い） */
export type Priority = "high" | "medium" | "low";

export const PRIORITIES: Priority[] = ["high", "medium", "low"];

export const PRIORITY_LABEL: Record<Priority, string> = { high: "高", medium: "中", low: "低" };

/** リスクの影響の表示 */
export const IMPACT_LABEL: Record<Priority, string> = { high: "大", medium: "中", low: "小" };

/** 重み付けのフィールドの名前と値の表示 */
export const LEVEL_NAME: Record<LevelField, string> = { priority: "優先度", impact: "影響" };
export const LEVEL_LABEL: Record<LevelField, Record<Priority, string>> = { priority: PRIORITY_LABEL, impact: IMPACT_LABEL };

export function isPriority(v: unknown): v is Priority {
  return typeof v === "string" && (PRIORITIES as string[]).includes(v);
}

/** 並べ替えに使う重み（宿題・質問は優先度、リスクは影響。影響の大は優先度の高と同じ扱い） */
export function levelOf(m: { priority?: Priority; impact?: Priority }): Priority | undefined {
  return m.priority ?? m.impact;
}

/** 重み付けの表示（例: 優先度 / 高、影響 / 大）。無ければ null */
export function levelText(m: { priority?: Priority; impact?: Priority }): { name: string; value: string } | null {
  if (m.priority) return { name: LEVEL_NAME.priority, value: PRIORITY_LABEL[m.priority] };
  if (m.impact) return { name: LEVEL_NAME.impact, value: IMPACT_LABEL[m.impact] };
  return null;
}

/** 並べ替えの順位（小さいほど先）。高 → 中・なし → 低 */
export function priorityRank(p: Priority | undefined): number {
  return p === "high" ? 0 : p === "low" ? 2 : 1;
}

export interface NoteMeta {
  kind: NoteKind;
  /** 担当者（宿題・リスク）・回答する人（質問） */
  assignee?: string;
  /** 期限 YYYY-MM-DD */
  due?: string;
  /** 優先度（宿題・質問のみ） */
  priority?: Priority;
  /** 影響（リスクのみ） */
  impact?: Priority;
  /** 宿題は完了、質問は回答済み、リスクは解消 */
  done?: boolean;
}

export interface NoteFields extends NoteMeta {
  comment: string;
}

export function isNoteKind(v: unknown): v is NoteKind {
  return typeof v === "string" && (NOTE_KINDS as string[]).includes(v);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDueDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 種類に合わない項目・空の項目を落とす（メモ・決定には担当者・期限・優先度・完了状態を持たせない。リスクは優先度でなく影響） */
export function normalizeFields(f: NoteFields): NoteFields {
  const out: NoteFields = { kind: f.kind, comment: f.comment };
  if (!hasTask(f.kind)) return out;
  const assignee = f.assignee?.trim();
  if (assignee) out.assignee = assignee;
  if (f.due && isDueDate(f.due)) out.due = f.due;
  // 種類を変えたときは、もう一方（宿題の優先度 ⇔ リスクの影響）を引き継ぐ
  const level = KINDS[f.kind].task.level;
  const v = f[level] ?? f[level === "priority" ? "impact" : "priority"];
  if (isPriority(v)) out[level] = v;
  if (f.done) out.done = true;
  return out;
}

/** 種類を変える。宿題 ⇔ リスクのときは優先度と影響を読み替えて引き継ぐ（高 ⇔ 大） */
export function withKind(f: NoteFields, kind: NoteKind): NoteFields {
  if (!hasTask(kind)) return { ...f, kind };
  const cur = hasTask(f.kind) ? f[KINDS[f.kind].task.level] : levelOf(f);
  const out: NoteFields = { ...f, kind, priority: undefined, impact: undefined };
  if (cur) out[KINDS[kind].task.level] = cur;
  return out;
}

// ---------- 会議中に素早く入力するための記法 ----------

const KIND_WORDS: Record<string, NoteKind> = Object.fromEntries(NOTE_KINDS.flatMap((k) => KINDS[k].words.map((w) => [w, k])));

/** 重み付けの記法。高・低は優先度、大・小は影響、中はどちらにも使う */
const LEVEL_WORDS: Record<string, { value: Priority; field?: LevelField }> = {
  高: { value: "high", field: "priority" },
  低: { value: "low", field: "priority" },
  大: { value: "high", field: "impact" },
  小: { value: "low", field: "impact" },
  中: { value: "medium" },
};

/** 全角の記号・数字を半角にそろえる */
function toHalfWidth(s: string): string {
  return s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, " ");
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 期限の書き方を YYYY-MM-DD にする。
 * `12/1`・`12-1`（年なし。半年以上前になるなら来年）、`2026/12/1`・`2026-12-01`、
 * `今日`・`明日`・`明後日`、`+3`（3 日後）
 */
export function parseDue(text: string, today: Date): string | null {
  const s = toHalfWidth(text).trim();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const after = (days: number) => {
    const d = new Date(base);
    d.setDate(d.getDate() + days);
    return formatDate(d);
  };
  if (s === "今日") return after(0);
  if (s === "明日") return after(1);
  if (s === "明後日") return after(2);
  const rel = /^\+(\d{1,3})$/.exec(s);
  if (rel) return after(Number(rel[1]));

  const full = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (full) {
    const v = `${full[1]}-${pad(Number(full[2]))}-${pad(Number(full[3]))}`;
    return isDueDate(v) ? v : null;
  }
  const md = /^(\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (md) {
    const m = Number(md[1]);
    const d = Number(md[2]);
    // 半年前の日付（対象月の末日を超える日は末日に丸める。例: 8/31 - 6ヶ月 → 2/28）
    const targetMonthIndex = base.getFullYear() * 12 + base.getMonth() - 6;
    const sixY = Math.floor(targetMonthIndex / 12);
    const sixM = ((targetMonthIndex % 12) + 12) % 12 + 1;
    const sixD = Math.min(base.getDate(), new Date(sixY, sixM, 0).getDate());
    let y = base.getFullYear();
    if (y < sixY || (y === sixY && (m < sixM || (m === sixM && d < sixD)))) y += 1;
    const v = `${y}-${pad(m)}-${pad(d)}`;
    return isDueDate(v) ? v : null;
  }
  return null;
}

/**
 * コメント先頭の記法を読み取り、種類・担当者・期限にする（読み取った部分はコメントから取り除く）。
 * - `/決` `/宿` `/質` `/リ` `/暗` `/メ`（`/決定` `/宿題` `/todo` `/質問` `/q` `/リスク` `/暗記` なども可）: 種類
 * - `@田中`: 担当者
 * - `!12/1`: 期限
 * - `/高` `/中` `/低`: 優先度、`/大` `/中` `/小`: 影響（リスク）。種類に合わせて読み替える（`/リ /高` は影響 大）
 * 記号は全角でもよい。先頭から空白区切りで続く間だけ読み、記法でない語が出たらそこから後はコメント。
 * 書かれていない項目は元の値（fields）のまま。
 */
export function applyShorthand(fields: NoteFields, today: Date): NoteFields {
  const out: NoteFields = { ...fields };
  let rest = fields.comment;
  let found = false;
  let taskToken = false;
  let level: { value: Priority; field?: LevelField } | null = null;
  for (;;) {
    const m = /^[ \t　]*(\S+)(?:[ \t　]+|\r?\n|$)/.exec(rest);
    if (!m) break;
    const token = toHalfWidth(m[1]);
    const head = token[0];
    const body = token.slice(1);
    if (head === "/" && KIND_WORDS[body.toLowerCase()]) {
      out.kind = KIND_WORDS[body.toLowerCase()];
    } else if (head === "/" && LEVEL_WORDS[body]) {
      level = LEVEL_WORDS[body];
      taskToken = true;
    } else if (head === "@" && body) {
      out.assignee = m[1].slice(1);
      taskToken = true;
    } else if (head === "!" && parseDue(body, today)) {
      out.due = parseDue(body, today)!;
      taskToken = true;
    } else {
      break;
    }
    found = true;
    rest = rest.slice(m[0].length);
  }
  if (!found) return fields;
  // 担当者・期限・優先度だけ書いたときは宿題、影響（/大 /小）を書いたときはリスクとみなす
  if (out.kind === "memo" && taskToken) out.kind = level?.field === "impact" ? "risk" : "action";
  if (level && hasTask(out.kind)) {
    const field = KINDS[out.kind].task.level;
    out[field] = level.value;
    if (field === "priority") delete out.impact;
    else delete out.priority;
  }
  out.comment = rest;
  return out;
}

/** 期限の表示（今年なら年を省く。例: 12/1、2027/1/15） */
export function dueLabel(due: string, today: Date): string {
  const [y, m, d] = due.split("-").map(Number);
  return y === today.getFullYear() ? `${m}/${d}` : `${y}/${m}/${d}`;
}

// ---------- 状態 ----------

/**
 * 完了にした日時（ISO 8601）の次の値。完了にしたときは now、完了のままなら前の値（記録の無い古いノートは無いまま）、
 * 未完了・完了を持たない種類なら undefined
 */
export function nextDoneAt(prev: { done?: boolean; doneAt?: string }, done: boolean | undefined, now: string): string | undefined {
  if (!done) return undefined;
  return prev.done ? prev.doneAt : now;
}

/** 完了にした日の表示（例: 11/28。記録が無ければ null） */
export function doneAtLabel(doneAt: string | undefined, today: Date): string | null {
  const d = doneAt ? new Date(doneAt) : null;
  return d && !Number.isNaN(d.getTime()) ? dueLabel(formatDate(d), today) : null;
}

/** 期限を過ぎてから完了にした日数（この PC での日付で数える。期限内・記録が無ければ 0） */
export function daysLate(due: string | undefined, doneAt: string | undefined): number {
  if (!due || !doneAt || !isDueDate(due)) return 0;
  const d = new Date(doneAt);
  if (Number.isNaN(d.getTime())) return 0;
  const [y, m, dd] = due.split("-").map(Number);
  const done = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.max(0, Math.round((done.getTime() - new Date(y, m - 1, dd).getTime()) / 86400000));
}

/** 未完了の宿題・未回答の質問 */
export function isOpen(m: NoteMeta): boolean {
  return hasTask(m.kind) && !m.done;
}

/** 期限を過ぎた未完了の宿題・質問 */
export function isOverdue(m: NoteMeta, today: Date): boolean {
  return isOpen(m) && !!m.due && m.due < formatDate(today);
}

/** ノートの種類・コメント・担当者・期限・優先度・影響・完了状態を NoteFields として取り出す */
export function fieldsOf(n: { comment: string } & Partial<NoteMeta>): NoteFields {
  return { kind: n.kind ?? "memo", comment: n.comment, assignee: n.assignee, due: n.due, priority: n.priority, impact: n.impact, done: n.done };
}

/** ノートに上書きする値（メモ・空の項目は undefined にしてファイルに書かない） */
export function fieldsPatch(f: NoteFields) {
  const n = normalizeFields(f);
  return {
    kind: n.kind === "memo" ? undefined : n.kind,
    comment: n.comment,
    assignee: n.assignee,
    due: n.due,
    priority: n.priority,
    impact: n.impact,
    done: n.done,
  };
}

export function sameFields(a: NoteFields, b: NoteFields): boolean {
  const x = normalizeFields(a);
  const y = normalizeFields(b);
  return x.kind === y.kind && x.comment === y.comment && x.assignee === y.assignee && x.due === y.due && x.priority === y.priority && x.impact === y.impact && !!x.done === !!y.done;
}
