import type { ReactNode } from "react";
import type { SaveState } from "../hooks/useNotesStore";
import type { Layout } from "../hooks/usePaneLayout";
import type { useRedSheet } from "../hooks/useRedSheet";
import { NOTES_SUFFIX } from "../lib/notesFile";
import { RED_SHEET_LABEL } from "../lib/redSheet";
import { FolderMenu } from "./FolderMenu";

const SAVE_LABEL: Record<SaveState, string> = {
  none: "保存: ---",
  pending: "保存: *未保存",
  saving: "保存: 保存中...",
  saved: "保存: 済",
  error: "保存: エラー",
};

const SAVE_STYLE: Record<SaveState, string> = {
  none: "text-dim",
  pending: "text-accent",
  saving: "text-dim",
  saved: "text-dim",
  error: "text-warn",
};

/** 役割グループの区切り線（狭幅で折り返しても邪魔にならない控えめな線） */
function Divider() {
  return <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-line" />;
}

/** 上端のヘッダー: ファイル一覧・配置の切り替え、フォルダ、ボード、横断検索、復習、開いている資料、赤シート、書いた人、ヘルプ、保存の状態 */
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
  /** フォルダ内の全ノート横断検索を開く */
  onOpenSearch(): void;
  /** 一問一答カード（復習） */
  onOpenReview(): void;
  /** ショートカット・記法の早見表を開く */
  onOpenHelp(): void;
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
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-panel px-2 py-1">
      {/* 表示・フォルダ操作 */}
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={props.onToggleTree}
          aria-pressed={props.treeOpen}
          className={`btn ${props.treeOpen ? "on" : ""}`}
          title="ファイル一覧の表示切替"
        >
          一覧
        </button>
        <button
          type="button"
          onClick={props.onToggleLayout}
          className="btn"
          title="資料とノートの配置を切り替え（左右 / 上下）"
        >
          {props.layout === "side" ? "左右" : "上下"}
        </button>
        <FolderMenu
          root={root}
          recentFolders={props.recentFolders}
          onPickFolder={props.onPickFolder}
          onOpenFolder={props.onOpenFolder}
          onRemoveRecent={props.onRemoveRecent}
        />
      </div>

      <Divider />

      {/* フォルダ横断・学習 */}
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={props.onOpenBoard}
          className="btn"
          title="フォルダ全体の未完了の宿題・質問・リスクと、決定事項の台帳"
        >
          ボード
        </button>
        <button
          type="button"
          onClick={props.onOpenSearch}
          className="btn"
          title="フォルダ内の全ノート（メモ・暗記を含む）を横断検索 (Ctrl+Shift+F)"
        >
          検索
        </button>
        <button
          type="button"
          onClick={props.onOpenReview}
          className="btn"
          title="暗記のノートを一問一答カードで復習します（覚えた / まだ で次に出す日を決める）"
        >
          復習
        </button>
      </div>

      <Divider />

      {/* 開いている資料パス（狭幅では縮み、必要なら右側グループが次行へ折り返す） */}
      <span className="min-w-0 flex-1 basis-[12ch] truncate text-bright" title={currentPath ?? undefined}>
        {currentPath ?? "--"}
      </span>

      {/* 補助ツール・ユーザー設定・保存状態 */}
      <div className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-1">
        {props.redSheet && <RedSheetControls sheet={props.redSheet} />}
        {props.author}
        <button
          type="button"
          onClick={props.onOpenHelp}
          className="btn"
          aria-label="ショートカット・記法の早見表"
          title="ショートカット・記法の早見表 (?)"
        >
          ?
        </button>
        {currentPath && (
          <span
            className={`shrink-0 whitespace-nowrap ${SAVE_STYLE[saveState]}`}
            title={props.saveError ?? (props.hasNotesFile ? `${currentPath}${NOTES_SUFFIX}` : "最初のノートを追加すると作成されます")}
          >
            {SAVE_LABEL[saveState]}
          </span>
        )}
      </div>
    </header>
  );
}

/** 赤シートの切り替え。入れると、隠すもの（全部 / 暗記だけ）と、見せたものを隠し直すボタンが出る */
function RedSheetControls({ sheet }: { sheet: ReturnType<typeof useRedSheet> }) {
  const on = sheet.mode !== "off";
  return (
    <span className="flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={() => sheet.setMode(on ? "off" : "all")}
        aria-pressed={on}
        className={`btn ${on ? "on" : ""}`}
        title="ノートを付けた文言を赤で隠します。資料の文言かノートの引用をクリックすると見えます（もう一度で隠す）"
      >
        赤シート
      </button>
      {on &&
        (["all", "memorize"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => sheet.setMode(m)}
            aria-pressed={sheet.mode === m}
            className={`btn ${sheet.mode === m ? "on" : ""}`}
          >
            {RED_SHEET_LABEL[m]}
          </button>
        ))}
      {on && sheet.revealedCount > 0 && (
        <button type="button" onClick={sheet.hideAll} className="btn" title="クリックで見せた文言をすべて隠し直します">
          隠し直す {sheet.revealedCount}
        </button>
      )}
    </span>
  );
}
