//! ノートファイル（`.notes.json`）の読み書き・競合検出・退避・孤立ノートの削除。

use crate::paths::{
    checked_root, notes_rel, read_string_bounded, resolve, resolve_existing, resolve_for_write, FolderState,
    MAX_NOTES_FILE_SIZE,
};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::State;

/// 保存しようとしたノートファイルが、最後に読んだ／書いた内容から外部で変更されていたときのエラー。
const NOTES_CONFLICT: &str = "NOTES_CONFLICT";

/// ディスク上の内容が expected（None は「ファイルが無い」）と同じか
fn matches_on_disk(path: &Path, expected: Option<&str>) -> Result<bool, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(expected.is_some_and(|e| e.as_bytes() == bytes.as_slice())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(expected.is_none()),
        Err(e) => Err(format!("ノートファイルを確認できません: {e}")),
    }
}

#[tauri::command]
pub(crate) async fn read_notes(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
) -> Result<Option<String>, String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = resolve_existing(&root_path, &canon, &notes_rel(&rel))? else {
            return Ok(None);
        };
        read_string_bounded(&path, MAX_NOTES_FILE_SIZE, "ノートファイル").map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ノートファイルをアトミックに書き込む（一時ファイル → rename）。
/// ディスク上の内容が expected と異なる（外部で変更された）ときは書き込まず `NOTES_CONFLICT` を返す。
#[tauri::command]
pub(crate) async fn write_notes(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
    content: String,
    expected: Option<String>,
) -> Result<(), String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_for_write(&root_path, &canon, &notes_rel(&rel))?;
        if !matches_on_disk(&path, expected.as_deref())? {
            return Err(NOTES_CONFLICT.to_string());
        }
        let mut tmp = path.clone().into_os_string();
        tmp.push(".tmp");
        let tmp = PathBuf::from(tmp);
        // 一時ファイルの名前でリンクが置かれていても、たどった先には書かない
        if fs::symlink_metadata(&tmp).is_ok() {
            fs::remove_file(&tmp).map_err(|e| format!("保存に失敗しました: {e}"))?;
        }
        fs::write(&tmp, content.as_bytes()).map_err(|e| format!("保存に失敗しました: {e}"))?;
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("保存に失敗しました: {e}")
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 競合した編集を `<資料名>.notes.conflict-<tag>.json` に退避する（既存ファイルは上書きしない）。
/// 作成したファイルのルートからの相対パスを返す。
#[tauri::command]
pub(crate) async fn write_notes_backup(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
    tag: String,
    content: String,
) -> Result<String, String> {
    if tag.is_empty() || tag.len() > 32 || !tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("不正な退避名です: {tag}"));
    }
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        for i in 1..=99 {
            let suffix = if i == 1 { String::new() } else { format!("-{i}") };
            let backup_rel = format!("{rel}.notes.conflict-{tag}{suffix}.json");
            let path = resolve_for_write(&root_path, &canon, &backup_rel)?;
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut f) => {
                    use std::io::Write;
                    f.write_all(content.as_bytes())
                        .map_err(|e| format!("退避に失敗しました: {e}"))?;
                    return Ok(backup_rel);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("退避に失敗しました: {e}")),
            }
        }
        Err("退避ファイルを作成できません（同名のファイルが多すぎます）".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 孤立したノートファイル（対応する資料が無いもの）を削除する。付け替え先へ書き込んだ後に使う。
/// - 資料が存在するノートファイルは削除しない
/// - ディスク上の内容が expected（付け替えのために読んだ内容）と異なれば削除せず `NOTES_CONFLICT` を返す
#[tauri::command]
pub(crate) async fn delete_orphan_notes(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
    expected: String,
) -> Result<(), String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || remove_orphan_notes(&root_path, &canon, &rel, &expected))
        .await
        .map_err(|e| e.to_string())?
}

fn remove_orphan_notes(root: &Path, canon: &Path, rel: &str, expected: &str) -> Result<(), String> {
    let doc = resolve(root, rel)?;
    if fs::symlink_metadata(&doc).is_ok() {
        return Err(format!("資料が存在するため削除しません: {rel}"));
    }
    let Some(path) = resolve_existing(root, canon, &notes_rel(rel))? else {
        return Ok(());
    };
    if !matches_on_disk(&path, Some(expected))? {
        return Err(NOTES_CONFLICT.to_string());
    }
    fs::remove_file(&path).map_err(|e| format!("ノートファイルを削除できません: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::temp_dir;

    #[test]
    fn remove_orphan_notes_is_guarded() {
        let root = temp_dir("remove-orphan");
        let canon = fs::canonicalize(&root).unwrap();
        fs::write(root.join("a.md"), "x").unwrap();
        fs::write(root.join("a.md.notes.json"), "A").unwrap();
        fs::write(root.join("gone.md.notes.json"), "G").unwrap();
        // 資料があるノートは消さない
        assert!(remove_orphan_notes(&root, &canon, "a.md", "A").is_err());
        assert!(root.join("a.md.notes.json").exists());
        // 内容が変わっていたら消さない
        assert_eq!(
            remove_orphan_notes(&root, &canon, "gone.md", "X"),
            Err(NOTES_CONFLICT.to_string())
        );
        assert!(root.join("gone.md.notes.json").exists());
        assert!(remove_orphan_notes(&root, &canon, "gone.md", "G").is_ok());
        assert!(!root.join("gone.md.notes.json").exists());
        // 既に無ければ何もしない
        assert!(remove_orphan_notes(&root, &canon, "gone.md", "G").is_ok());
        assert!(remove_orphan_notes(&root, &canon, "../gone.md", "G").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn matches_on_disk_detects_external_change() {
        let root = temp_dir("conflict");
        let p = root.join("a.md.notes.json");
        // ファイルが無い
        assert!(matches_on_disk(&p, None).unwrap());
        assert!(!matches_on_disk(&p, Some("x")).unwrap());
        // ファイルがある
        fs::write(&p, "x").unwrap();
        assert!(matches_on_disk(&p, Some("x")).unwrap());
        assert!(!matches_on_disk(&p, Some("y")).unwrap());
        assert!(!matches_on_disk(&p, None).unwrap());
        let _ = fs::remove_dir_all(&root);
    }
}
