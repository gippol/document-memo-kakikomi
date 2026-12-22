import { APP_NAME, APP_VERSION } from "../lib/appInfo";
import { folderLabel, formatFolderName } from "./FolderMenu";

interface Props {
  error: string | null;
  recentFolders: string[];
  onPickFolder(): void;
  onOpenFolder(root: string): void;
  onRemoveRecent(root: string): void;
}

/** 資料フォルダを開く前の最初の画面 */
export function WelcomeScreen({ error, recentFolders, onPickFolder, onOpenFolder, onRemoveRecent }: Props) {
  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="w-[56ch] max-w-full">
        <pre className="text-bright">{`${APP_NAME} v${APP_VERSION}\n------------------`}</pre>
        <p className="mt-2 text-dim">資料を変更せず、別ファイル (.notes.json) にメモを残します。</p>
        <p className="mt-4">
          <span className="text-dim">&gt; </span>
          <button type="button" onClick={onPickFolder} className="btn">
            資料フォルダを開く
          </button>
          <span className="ml-1 animate-pulse">_</span>
        </p>
        {error && <p className="mt-2 text-bright">[!] {error}</p>}

        {recentFolders.length > 0 && (
          <section className="mt-6" aria-label="最近開いたフォルダ">
            <div className="border-b border-line pb-1 text-dim">最近開いたフォルダ ({recentFolders.length})</div>
            <ul className="mt-1 max-h-[45vh] overflow-auto">
              {recentFolders.map((path) => {
                const { name, parent } = folderLabel(path);
                return (
                  <li key={path} className="flex items-center gap-1 hover:bg-hl">
                    <button
                      type="button"
                      onClick={() => onOpenFolder(path)}
                      title={path}
                      className="min-w-0 flex-1 px-1 py-1 text-left cursor-pointer"
                    >
                      <span className="block truncate text-bright">{formatFolderName(name)}</span>
                      {parent && <span className="block truncate text-xs text-dim">{parent}</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveRecent(path)}
                      aria-label={`${name} を履歴から外す`}
                      title="履歴から外す"
                      className="shrink-0 px-1.5 py-1 text-dim hover:text-bright cursor-pointer"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
