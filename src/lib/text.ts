/**
 * UTF-16 のサロゲートペアの途中で文字列を切らないための切り出しユーティリティ。
 * 絵文字（📌 等）やサロゲートペア漢字（𠮷 等）の途中で .slice() すると孤立サロゲートができ、
 * JSON 出力や Tauri の IPC（Rust serde_json）で失敗するのを防ぐ。
 */

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** 先頭から最大 max コード単位まで、サロゲートペアを割らずに切り出す */
export function safeSliceStart(s: string, max: number): string {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let end = max;
  if (isHighSurrogate(s.charCodeAt(end - 1)) && isLowSurrogate(s.charCodeAt(end))) {
    end -= 1;
  }
  return s.slice(0, end);
}

/** 末尾から最大 max コード単位まで、サロゲートペアを割らずに切り出す */
export function safeSliceEnd(s: string, max: number): string {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let start = s.length - max;
  if (isLowSurrogate(s.charCodeAt(start)) && isHighSurrogate(s.charCodeAt(start - 1))) {
    start += 1;
  }
  return s.slice(start);
}

/** 先頭から最大 max コード単位までに収め、超過時のみ suffix を付ける */
export function safeTruncate(s: string, max: number, suffix = "…"): string {
  return s.length > max ? safeSliceStart(s, max) + suffix : s;
}
