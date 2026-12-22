import { formatRef } from "../lib/sheet";
import type { CellSelection } from "./SheetViewer";
import type { TextSelection } from "./Viewer";

/** 資料上の選択（Markdown・Word: テキスト範囲 / Excel: セル範囲） */
export type DocSelection = ({ kind: "text" } & TextSelection) | ({ kind: "cell" } & CellSelection);

/** 下端のフッター: 選択中の範囲か、資料に合わせた操作の説明 */
export function AppFooter({ selection, isSheet }: { selection: DocSelection | null; isSheet: boolean }) {
  return (
    <footer className="truncate border-t border-line bg-panel px-2 py-0.5 text-dim">
      {selection
        ? `SEL ${selection.kind === "cell" ? `${selection.sheet}!${formatRef(selection.range)}` : `${selection.start}-${selection.end}`} "${
            selection.quote.length > 40 ? selection.quote.slice(0, 40) + "..." : selection.quote
          }"  |  Ctrl+M: ノート追加`
        : isSheet
          ? "セルをクリック・ドラッグで選択 (Shift+クリックで拡張 / 行・列番号で行・列全体) -> Ctrl+M: ノート追加  |  Ctrl+Shift+M: 全体メモ  |  Ctrl+Shift+F: 横断検索  |  ?: ヘルプ"
          : "テキスト選択 -> Ctrl+M: ノート追加  |  Ctrl+Shift+M: 全体メモ  |  Ctrl+Shift+F: 横断検索  |  ?: ヘルプ"}
    </footer>
  );
}
