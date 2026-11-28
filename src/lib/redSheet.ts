import type { NoteKind } from "./noteMeta";

/**
 * 赤シート: ノートを付けた文言を赤で塗って隠し、クリックで見せる（もう一度クリックで隠す）。
 * 資料もノートファイルも書き換えない（ハイライトの上に塗りを重ねるだけ）。
 * - off: 隠さない / all: ノートを付けた文言を全部隠す / memorize: 種類が暗記のものだけ隠す
 */
export type RedSheetMode = "off" | "all" | "memorize";

export const RED_SHEET_LABEL: Record<Exclude<RedSheetMode, "off">, string> = { all: "全部", memorize: "暗記だけ" };

type Covered = { id: string; kind?: NoteKind };

/** 赤シートの対象か（見せているかどうかは問わない） */
export function coveredBySheet(note: Covered, mode: RedSheetMode): boolean {
  if (mode === "off") return false;
  return mode === "all" || note.kind === "memorize";
}

/** いま赤で塗って隠しているか（対象のうち、クリックで見せたもの以外） */
export function hiddenBySheet(note: Covered, mode: RedSheetMode, revealed: ReadonlySet<string>): boolean {
  return coveredBySheet(note, mode) && !revealed.has(note.id);
}

/** 見せる・隠すを切り替えた後の「見せているノート」 */
export function toggleRevealed(revealed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(revealed);
  if (!next.delete(id)) next.add(id);
  return next;
}
