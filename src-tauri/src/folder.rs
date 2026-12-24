//! 許可フォルダ履歴の管理・フォルダ選択・フォルダ開始とファイル監視。

use crate::paths::{should_emit_fs_change, to_rel, FolderState, OpenFolder};
use notify::{EventKind, RecursiveMode, Watcher};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// 利用者がフォルダ選択ダイアログで選んだフォルダの一覧（新しい順）を置くファイル。
/// アプリの設定フォルダ（Windows では `%APPDATA%\<identifier>`）に置く。
/// `open_folder` はここにあるフォルダしか開かない（WebView 側のコードが任意のフォルダを開けないようにする）。
const ALLOWED_FOLDERS_FILE: &str = "allowed-folders.json";
const ALLOWED_FOLDERS_MAX: usize = 20;

fn allowed_folders_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join(ALLOWED_FOLDERS_FILE))
        .map_err(|e| format!("設定フォルダが見つかりません: {e}"))
}

/// 一覧を読む。無い・壊れている場合は空として扱う（フォルダを選び直せば作り直される）。
fn read_allowed_folders(path: &Path) -> Vec<String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

/// root を一覧の先頭に入れ、古いものは ALLOWED_FOLDERS_MAX 件を超えた分だけ捨てる。
fn remember_folder(list: Vec<String>, root: &str) -> Vec<String> {
    std::iter::once(root.to_string())
        .chain(list.into_iter().filter(|r| r != root))
        .take(ALLOWED_FOLDERS_MAX)
        .collect()
}

/// 一覧から指定したフォルダを外す（順序は保つ）。
fn forget_folder(list: Vec<String>, root: &str) -> Vec<String> {
    list.into_iter().filter(|r| r != root).collect()
}

fn write_allowed_folders(path: &Path, list: &[String]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("設定を保存できません: {e}"))?;
    }
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| format!("設定を保存できません: {e}"))
}

/// 最近開いた（許可済みの）フォルダの一覧を新しい順で返す。
/// 共有フォルダが切断されていても UI が固まらないよう、ここでは各パスの存在確認は行わない。
#[tauri::command]
pub(crate) async fn list_allowed_folders(app: AppHandle) -> Result<Vec<String>, String> {
    let path = allowed_folders_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || Ok(read_allowed_folders(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// 指定したフォルダを「最近開いたフォルダ」の許可一覧から外し、更新後の一覧を返す。
#[tauri::command]
pub(crate) async fn remove_allowed_folder(app: AppHandle, root: String) -> Result<Vec<String>, String> {
    let path = allowed_folders_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let prev = read_allowed_folders(&path);
        let prev_len = prev.len();
        let next = forget_folder(prev, &root);
        if next.len() != prev_len {
            write_allowed_folders(&path, &next)?;
        }
        Ok(next)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// フォルダ選択ダイアログを出し、選ばれたフォルダを「開いてよいフォルダ」として覚える。
/// 選んだフォルダのパスを返す（キャンセルしたら None）。開くのは続けて `open_folder` で行う。
/// 選択ダイアログは WebView に許可せず、ここで出したダイアログの結果だけを使う。
#[tauri::command]
pub(crate) async fn pick_folder(app: AppHandle, window: tauri::Window) -> Result<Option<String>, String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("資料フォルダを開く")
        .pick_folder(move |picked| {
            let _ = tx.try_send(picked);
        });
    let Some(picked) = rx.recv().await.flatten() else {
        return Ok(None);
    };
    let root = picked
        .into_path()
        .map_err(|e| format!("フォルダを扱えません: {e}"))?
        .to_string_lossy()
        .into_owned();
    let path = allowed_folders_path(&app)?;
    let root_for_write = root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        write_allowed_folders(&path, &remember_folder(read_allowed_folders(&path), &root_for_write))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(root))
}

/// 資料フォルダを開く。以降のコマンドはこのフォルダに対してのみ動く。
/// - 開けるのは `pick_folder` で利用者が選んだことのあるフォルダだけ
/// - フォルダを監視し、変更されたファイルの相対パスを `fs-changed` イベントで通知する
/// - 資料内の相対画像はカスタムプロトコル `docasset` で、いま開いているフォルダ内のみ配信する
///   （フォルダを切り替えると前のフォルダの画像は即座に配信対象外になる）
#[tauri::command]
pub(crate) async fn open_folder(app: AppHandle, state: State<'_, FolderState>, root: String) -> Result<(), String> {
    let allowed_path = allowed_folders_path(&app)?;
    let state_arc = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let allowed = read_allowed_folders(&allowed_path);
        if !allowed.contains(&root) {
            return Err(format!("「資料フォルダを開く」からもう一度選んでください: {root}"));
        }
        let root_path = PathBuf::from(&root);
        if !root_path.is_absolute() || !root_path.is_dir() {
            return Err(format!("フォルダが見つかりません: {root}"));
        }
        let canon = fs::canonicalize(&root_path).map_err(|e| format!("フォルダを開けません: {e}"))?;
        let watch_root = root_path.clone();
        let emit_app = app.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            let paths: Vec<String> = event
                .paths
                .iter()
                .filter_map(|p| to_rel(&watch_root, p))
                .filter(|p| should_emit_fs_change(p))
                .collect();
            if !paths.is_empty() {
                let _ = emit_app.emit("fs-changed", paths);
            }
        })
        .map_err(|e| e.to_string())?;
        watcher
            .watch(&root_path, RecursiveMode::Recursive)
            .map_err(|e| e.to_string())?;
        // 最近開いた順の先頭に上げる（保存失敗しても開くこと自体は続行する）
        if allowed.first().map(String::as_str) != Some(root.as_str()) {
            let _ = write_allowed_folders(&allowed_path, &remember_folder(allowed, &root));
        }
        // 古いウォッチャーの Drop（監視スレッドの終了待ち）は Mutex のロックを外してから行う
        let old = {
            let mut guard = state_arc
                .lock()
                .map_err(|_| "内部エラー（状態をロックできません）".to_string())?;
            guard.replace(OpenFolder {
                root,
                canon,
                _watcher: watcher,
            })
        };
        drop(old);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::temp_dir;

    #[test]
    fn remember_folder_puts_latest_first_without_duplicates() {
        let list = vec!["a".to_string(), "b".to_string()];
        assert_eq!(remember_folder(list.clone(), "b"), vec!["b", "a"]);
        assert_eq!(remember_folder(list, "c"), vec!["c", "a", "b"]);
        let many: Vec<String> = (0..ALLOWED_FOLDERS_MAX).map(|i| i.to_string()).collect();
        let r = remember_folder(many, "new");
        assert_eq!(r.len(), ALLOWED_FOLDERS_MAX);
        assert_eq!(r[0], "new");
        assert!(!r.contains(&(ALLOWED_FOLDERS_MAX - 1).to_string()));
    }

    #[test]
    fn forget_folder_removes_target_and_preserves_order() {
        let list = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        assert_eq!(forget_folder(list.clone(), "b"), vec!["a", "c"]);
        assert_eq!(forget_folder(list, "none"), vec!["a", "b", "c"]);
    }

    #[test]
    fn allowed_folders_round_trip_and_tolerate_broken_file() {
        let dir = temp_dir("allowed");
        let path = dir.join("cfg").join(ALLOWED_FOLDERS_FILE);
        assert!(read_allowed_folders(&path).is_empty());
        write_allowed_folders(&path, &["C:\\資料".to_string()]).unwrap();
        assert_eq!(read_allowed_folders(&path), vec!["C:\\資料"]);
        fs::write(&path, "{ broken").unwrap();
        assert!(read_allowed_folders(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
