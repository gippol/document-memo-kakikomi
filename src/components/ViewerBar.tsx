import type { ReactNode } from "react";
import type { PaperTone } from "../lib/viewerPrefs";

interface Props {
  /** 左側に出す現在位置などの短い表示（例: "p.3 / 12"） */
  status?: string;
  /** 形式固有の追加コントロール（Word の 紙面/簡易 切替など） */
  extra?: ReactNode;
  /** 現在の実効倍率（%） */
  zoomPct: number;
  minPct: number;
  maxPct: number;
  /** PDF の「幅に合わせる」モード中か（未指定なら「幅」ボタンを出さない） */
  isFit?: boolean;
  onZoomOut(): void;
  onZoomIn(): void;
  onZoomReset(): void;
  onZoomFit?: () => void;
  paperTone: PaperTone;
  onToggleTone(): void;
  toneTitle?: string;
}

/** ビューア上端のスリムな操作バー（現在位置・ズーム・紙面トーン切替） */
export function ViewerBar(props: Props) {
  const { status, zoomPct, minPct, maxPct, isFit, paperTone, toneTitle } = props;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-2 py-0.5 text-xs text-dim">
      {status && <span className="truncate">{status}</span>}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {props.extra && (
          <>
            {props.extra}
            <span className="select-none text-line" aria-hidden="true">
              |
            </span>
          </>
        )}
        <div className="flex items-center gap-0.5" role="group" aria-label="表示倍率">
          <button
            type="button"
            className="cursor-pointer px-1 hover:bg-line hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim"
            disabled={zoomPct <= minPct}
            title="縮小"
            aria-label="縮小"
            onClick={props.onZoomOut}
          >
            −
          </button>
          <button
            type="button"
            className={`min-w-[4.5ch] cursor-pointer px-1 text-center tabular-nums hover:bg-line hover:text-bright ${!isFit && zoomPct !== 100 ? "text-accent" : "text-fg"}`}
            title="100% に戻す"
            aria-label={`表示倍率 ${zoomPct}%（クリックで 100% に戻す）`}
            onClick={props.onZoomReset}
          >
            {zoomPct}%
          </button>
          <button
            type="button"
            className="cursor-pointer px-1 hover:bg-line hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-dim"
            disabled={zoomPct >= maxPct}
            title="拡大"
            aria-label="拡大"
            onClick={props.onZoomIn}
          >
            +
          </button>
          {props.onZoomFit && (
            <button
              type="button"
              className={`ml-0.5 cursor-pointer px-1 ${isFit ? "bg-fg text-bg" : "hover:bg-line hover:text-fg"}`}
              aria-pressed={Boolean(isFit)}
              title="表示幅に合わせる"
              onClick={props.onZoomFit}
            >
              幅
            </button>
          )}
        </div>
        <span className="select-none text-line" aria-hidden="true">
          |
        </span>
        <button
          type="button"
          className={`cursor-pointer px-1 ${paperTone === "dark" ? "bg-fg text-bg" : "hover:bg-line hover:text-fg"}`}
          aria-pressed={paperTone === "dark"}
          title={toneTitle ?? "紙面の明るさを切り替え（明 / 暗）"}
          onClick={props.onToggleTone}
        >
          紙:{paperTone === "dark" ? "暗" : "明"}
        </button>
      </div>
    </div>
  );
}
