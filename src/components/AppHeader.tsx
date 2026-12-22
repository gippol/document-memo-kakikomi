import type { ReactNode } from "react";
import type { SaveState } from "../hooks/useNotesStore";
import type { Layout } from "../hooks/usePaneLayout";
import type { useRedSheet } from "../hooks/useRedSheet";
import { NOTES_SUFFIX } from "../lib/notesFile";
import { RED_SHEET_LABEL } from "../lib/redSheet";
import { FolderMenu } from "./FolderMenu";

const SAVE_LABEL: Record<SaveState, string> = {
  none: "NOTES: ---",
  pending: "NOTES: *未保存",
  saving: "NOTES: 保存中...",
  saved: "NOTES: 保存済",
  error: "NOTES: ERR",
};

/** 上端のヘッダー: ファイル一覧・配置の切り替え、フォルダ、ボード、復習、開いている資料、赤シート、書いた人、保存の状態 */
export function AppHeader(props: {
  root: string;
  currentPath: string | null;
  treeOpen: boolean;
  onToggleTree(): void;
  layout: Layout;
  onToggleLayout(): void;
  recentFolders: string[];
  onPickFolder(): void;
  onOpenFolder(root: string): void;
  onRemoveRecent(root: string): void;
  onOpenBoard(): void;
  /** 一問一答カード（復習） */
  onOpenReview(): void;
  /** 書いた人の設定（AuthorSetting） */
  author: ReactNode;
  saveState: SaveState;
  saveError: string | null;
  /** ノートファイルがあるか（無ければ最初のノートを追加したときに作る） */
  hasNotesFile: boolean;
  /** 赤シート（資料を開いているときだけ） */
  redSheet: ReturnType<typeof useRedSheet> | null;
}) {
  const { root, currentPath, saveState } = props;
  return (
    <header className="flex items-center gap-2 border-b border-line bg-panel px-2 py-1">
      <button onClick={props.onToggleTree} className={`btn ${props.treeOpen ? "on" : ""}`} title="ファイル一覧の表示切替">
        TREE
      </button>
      <button onClick={props.onToggleLayout} className="btn" title="資料とノートの配置を切り替え（左右 / 上下）">
        {props.layout === "side" ? "左右" : "上下"}
      </button>
      <FolderMenu
        root={root}
        recentFolders={props.recentFolders}
        onPickFolder={props.onPickFolder}
        onOpenFolder={props.onOpenFolder}
        onRemoveRecent={props.onRemoveRecent}
      />
      <button onClick={props.onOpenBoard} className="btn" title="フォルダ全体の未完了の宿題・質問・リスクと、決定事項の台帳">
        BOARD
      </button>
      <button onClick={props.onOpenReview} className="btn" title="暗記のノートを一問一答カードで復習します（覚えた / まだ で次に出す日を決める）">
        復習
      </button>
      <span className="truncate text-bright">{currentPath ?? "--"}</span>
      <span className="ml-auto" />
      {props.redSheet && <RedSheetControls sheet={props.redSheet} />}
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

/** 赤シートの切り替え。入れると、隠すもの（全部 / 暗記だけ）と、見せたものを隠し直すボタンが出る */
function RedSheetControls({ sheet }: { sheet: ReturnType<typeof useRedSheet> }) {
  const on = sheet.mode !== "off";
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        onClick={() => sheet.setMode(on ? "off" : "all")}
        className={`btn ${on ? "on" : ""}`}
        title="ノートを付けた文言を赤で隠します。資料の文言かノートの引用をクリックすると見えます（もう一度で隠す）"
      >
        赤シート
      </button>
      {on &&
        (["all", "memorize"] as const).map((m) => (
          <button key={m} onClick={() => sheet.setMode(m)} className={`btn ${sheet.mode === m ? "on" : ""}`}>
            {RED_SHEET_LABEL[m]}
          </button>
        ))}
      {on && sheet.revealedCount > 0 && (
        <button onClick={sheet.hideAll} className="btn" title="クリックで見せた文言をすべて隠し直します">
          隠し直す {sheet.revealedCount}
        </button>
      )}
    </span>
  );
}
