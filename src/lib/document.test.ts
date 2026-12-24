import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { AUTO_OPEN_MAX_BYTES, formatBytes, isRetryableLoadError, loadDocument } from "./document";

describe("formatBytes", () => {
  it("バイト・KB・MB を読みやすく整形する", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12 MB");
  });
});

describe("isRetryableLoadError", () => {
  it("サイズ超過や不正パスは再試行しない", () => {
    expect(isRetryableLoadError("資料「a.pdf」のサイズが大きすぎます（120 MB / 上限 100 MB）")).toBe(false);
    expect(isRetryableLoadError("開いていないフォルダへのアクセスです: C:/x")).toBe(false);
    expect(isRetryableLoadError("資料フォルダの外を指すパスです: ../x.md")).toBe(false);
    expect(isRetryableLoadError("不正なパスです: ../x.md")).toBe(false);
  });

  it("一時的な読み取り失敗は再試行する", () => {
    expect(isRetryableLoadError("資料を読めません: sharing violation")).toBe(true);
    expect(isRetryableLoadError(new Error("一時的なエラー"))).toBe(true);
  });
});

describe("loadDocument", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("サイズ超過エラーはリトライせず 1 回で失敗する", async () => {
    const spy = vi
      .spyOn(api, "readDocument")
      .mockRejectedValue("資料「big.md」のサイズが大きすぎます（25 MB / 上限 20 MB）");

    await expect(loadDocument("C:/root", "big.md", {}, 3)).rejects.toContain("サイズが大きすぎます");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("未対応の拡張子はバックエンドを呼ばず 1 回で失敗する", async () => {
    const spy = vi.spyOn(api, "readDocumentBytes");
    await expect(loadDocument("C:/root", "movie.mp4", {}, 3)).rejects.toThrow("未対応の形式です");
    expect(spy).not.toHaveBeenCalled();
  });

  it("大容量バイナリの解析失敗はリトライせず 1 回で失敗する", async () => {
    const big = new ArrayBuffer(AUTO_OPEN_MAX_BYTES + 1);
    const spy = vi.spyOn(api, "readDocumentBytes").mockResolvedValue(big);

    await expect(loadDocument("C:/root", "broken.docx", {}, 3)).rejects.toThrow("Word ファイルを解析できません");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("パスワード付き PDF は二重ラップせずリトライもしない", async () => {
    const pdfMod = await import("./pdf");
    const pwErr = new Error("Password required");
    pwErr.name = "PasswordException";
    const readSpy = vi.spyOn(api, "readDocumentBytes").mockResolvedValue(new ArrayBuffer(16));
    vi.spyOn(pdfMod, "pdfToHtml").mockRejectedValue(pwErr);

    await expect(loadDocument("C:/root", "secret.pdf", {}, 3)).rejects.toThrow(/^パスワード付きの PDF は開けません$/);
    expect(readSpy).toHaveBeenCalledTimes(1);
  });
});
