/** localStorage の読み書き（使えない環境でも落ちないようにする） */

const PREFIX = "document-memo-kakikomi:";

export const LS_KEYS = {
  lastRoot: `${PREFIX}lastRoot`,
  lastDoc: (root: string) => `${PREFIX}lastDoc:${root}`,
  layout: `${PREFIX}layout`,
  /** 左の一覧（見出しの目次・ページ一覧・スライド一覧）を開いているか（"0" で閉じている） */
  tocOpen: `${PREFIX}tocOpen`,
  /** PowerPoint の表示（"cards" で文字のカード。既定は図） */
  pptxView: `${PREFIX}pptxView`,
  /** Word の表示（"simple" で簡易表示。既定は紙面） */
  docxView: `${PREFIX}docxView`,
  /** 紙面のトーン（"dark" で暗い紙面。既定は明るい紙面） */
  paperTone: `${PREFIX}paperTone`,
  /** Markdown・Word・PowerPoint・Excel の表示倍率（% 整数。既定は 100） */
  docZoom: `${PREFIX}docZoom`,
  /** PDF の表示倍率（"fit" で幅合わせ、または % 整数。既定は "fit"） */
  pdfZoom: `${PREFIX}pdfZoom`,
  paneSize: (layout: string) => `${PREFIX}notesSize:${layout}`,
  /** 左のファイル一覧の幅（px） */
  treeWidth: `${PREFIX}treeWidth`,
  /** ノートに記録する名前（無ければ git の user.name。空文字は記録しない） */
  author: `${PREFIX}author`,
};

export function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function lsRemove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* noop */
  }
}

export function lsSet(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* noop */
  }
}
