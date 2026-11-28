import type { ReactNode } from "react";
import type { SaveState } from "../hooks/useNotesStore";
import type { Layout } from "../hooks/usePaneLayout";
import { NOTES_SUFFIX } from "../lib/notesFile";

const SAVE_LABEL: Record<SaveState, string> = {
  none: "NOTES: ---",
  pending: "NOTES: *未保存",
  saving: "NOTES: 保存中...",
  saved: "NOTES: 保存済",
  error: "NOTES: ERR",
};

/** 上端のヘッダー: ファイル一覧・配置の切り替え、フォルダ、ボード、開いている資料、書いた人、保存の状態 */
export function AppHeader(props: {
  root: string;
  currentPath: string | null;
  treeOpen: boolean;
  onToggleTree(): void;
  layout: Layout;
  onToggleLayout(): void;
  onPickFolder(): void;
  onOpenBoard(): void;
  /** 書いた人の設定（AuthorSetting） */
  author: ReactNode;
  saveState: SaveState;
  saveError: string | null;
  /** ノートファイルがあるか（無ければ最初のノートを追加したときに作る） */
  hasNotesFile: boolean;
}) {
  const { root, currentPath, saveState } = props;
  const rootName = root.split(/[\\/]/).filter(Boolean).pop();
  return (
    <header className="flex items-center gap-2 border-b border-line bg-panel px-2 py-1">
      <button onClick={props.onToggleTree} className={`btn ${props.treeOpen ? "on" : ""}`} title="ファイル一覧の表示切替">
        TREE
      </button>
      <button onClick={props.onToggleLayout} className="btn" title="資料とノートの配置を切り替え（左右 / 上下）">
        {props.layout === "side" ? "左右" : "上下"}
      </button>
      <button onClick={props.onPickFolder} className="btn" title={root}>
        {rootName}/
      </button>
      <button onClick={props.onOpenBoard} className="btn" title="フォルダ全体の未完了の宿題・質問・リスクと、決定事項の台帳">
        BOARD
      </button>
      <span className="truncate text-bright">{currentPath ?? "--"}</span>
      <span className="ml-auto" />
      {props.author}
      {currentPath && (
        <span
          className={`shrink-0 ${saveState === "error" || saveState === "pending" ? "text-bright" : "text-dim"}`}
          title={props.saveError ?? (props.hasNotesFile ? `${currentPath}${NOTES_SUFFIX}` : "最初のノートを追加すると作成されます")}
        >
          {SAVE_LABEL[saveState]}
        </span>
      )}
    </header>
  );
}
