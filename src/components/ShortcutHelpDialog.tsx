import { useRef } from "react";
import { useModalDialog } from "../hooks/useModalDialog";

interface Props {
  onClose(): void;
}

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: "基本操作",
    rows: [
      ["Ctrl+M", "選択範囲にノートを追加"],
      ["Ctrl+Shift+M", "全体メモを追加（資料全体・現在の節・スライド・シート）"],
      ["Ctrl+Shift+F", "フォルダ内の全ノートを横断検索"],
      ["Ctrl+Z", "直前に削除したノートを元に戻す（入力欄以外）"],
      ["?", "このショートカット・記法の早見表を開く"],
    ],
  },
  {
    title: "ノート編集・削除",
    rows: [
      ["Ctrl+Enter", "ノートを保存・更新"],
      ["Esc", "編集・検索語・ダイアログをキャンセル／閉じる"],
      ["ダブルクリック", "ノートの本文をその場で編集"],
      ["y / n / Esc", "削除確認中に削除を実行 (y) またはキャンセル (n / Esc)"],
    ],
  },
  {
    title: "復習モード（一問一答カード）",
    rows: [
      ["Space / Enter", "答えを表示"],
      ["1", "まだ（今日の列の最後に戻す）"],
      ["2", "覚えた（次回の復習日を延ばす）"],
    ],
  },
  {
    title: "コメント先頭の記法",
    rows: [
      ["/決 /宿 /質 /リ /暗 /メ", "ノートの種類（決定・宿題・質問・リスク・暗記・メモ）"],
      ["@名前", "担当者（宿題・質問・リスク）"],
      ["!12/1  !+3  !明日", "期限を設定"],
      ["/高 /中 /低", "優先度（宿題・質問）"],
      ["/大 /中 /小", "影響（リスク）"],
      ["$...$  $$...$$", "LaTeX 数式を KaTeX で表示"],
    ],
  },
];

/** ショートカットキーと先頭記法の早見表ダイアログ（? キーまたはヘッダーの [ ? ] で開く） */
export function ShortcutHelpDialog({ onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useModalDialog({ containerRef: dialogRef, onClose, initialFocusRef: closeRef });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="ショートカット・記法の早見表"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col border border-line bg-bg outline-none"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
          <span className="text-bright">ショートカット・記法の早見表</span>
          <button ref={closeRef} type="button" onClick={onClose} className="btn ml-auto">
            閉じる
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-3 py-3">
          {SECTIONS.map((sec) => (
            <section key={sec.title}>
              <h3 className="mb-1 border-b border-line pb-0.5 text-accent">{sec.title}</h3>
              <dl className="space-y-1">
                {sec.rows.map(([key, desc]) => (
                  <div key={key} className="flex flex-wrap items-baseline gap-x-2">
                    <dt className="w-[24ch] shrink-0 text-bright">{key}</dt>
                    <dd className="min-w-0 flex-1 text-fg">{desc}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <div className="border-t border-line px-3 py-1 text-dim">Tab: 移動 / Esc: 閉じる</div>
      </div>
    </div>
  );
}
