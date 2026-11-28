import { APP_NAME, APP_VERSION } from "../lib/appInfo";

/** 資料フォルダを開く前の最初の画面 */
export function WelcomeScreen({ error, onPickFolder }: { error: string | null; onPickFolder(): void }) {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="w-[56ch]">
        <pre className="text-bright">{`${APP_NAME} v${APP_VERSION}\n------------------`}</pre>
        <p className="mt-2 text-dim">資料を変更せず、別ファイル (.notes.json) にメモを残します。</p>
        <p className="mt-4">
          <span className="text-dim">&gt; </span>
          <button onClick={onPickFolder} className="btn">
            資料フォルダを開く
          </button>
          <span className="ml-1 animate-pulse">_</span>
        </p>
        {error && <p className="mt-2 text-bright">[!] {error}</p>}
      </div>
    </div>
  );
}
