//! 資料の一覧取得・読み込み・設定ファイル・git ユーザー名。

use crate::encoding::decode_text;
use crate::paths::{
    checked_root, doc_of_notes, is_supported, read_file_bounded, read_string_bounded, resolve_existing, to_rel,
    visit_files, FolderState, CONFIG_FILE, MAX_BINARY_DOC_SIZE, MAX_NOTES_FILE_SIZE, MAX_TEXT_DOC_SIZE, NOTES_SUFFIX,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use tauri::ipc::Response;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocEntry {
    /// ルートからの相対パス（区切りは `/`）
    path: String,
    has_notes: bool,
    /// ファイルサイズ（バイト）
    size: u64,
}

/// 対応する資料が見つからない（資料のリネーム・移動・削除で取り残された）ノートファイル
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrphanNotes {
    /// 元の資料のルートからの相対パス（ノートファイルのパスから `.notes.json` を除いたもの）
    path: String,
    /// ノートの件数（読めなければ None）
    note_count: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocList {
    docs: Vec<DocEntry>,
    orphans: Vec<OrphanNotes>,
    /// 走査の深さ上限または件数上限に達して一部を省略したか
    truncated: bool,
}

#[derive(Serialize)]
pub(crate) struct DocContent {
    content: String,
    sha256: String,
    /// 判定した文字コード（"UTF-8" / "Shift_JIS" / "EUC-JP" など。WHATWG の名前）
    encoding: String,
}

/// フォルダ内のノートファイル 1 つ分（宿題・質問ボード用）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotesEntry {
    /// 資料のルートからの相対パス（ノートファイルのパスから `.notes.json` を除いたもの）
    path: String,
    /// ノートファイルの内容（読めなければ None）
    json: Option<String>,
    /// 対応する資料があるか（無ければ孤立したノート）
    doc_exists: bool,
}

/// ノートファイルに含まれるノートの件数（上限超過のファイルは読まない）
fn count_notes(path: &Path, size: u64) -> Option<usize> {
    if size > MAX_NOTES_FILE_SIZE {
        return None;
    }
    let json: serde_json::Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    json.get("notes")?.as_array().map(Vec::len)
}

fn walk(root: &Path, dir: &Path, out: &mut DocList) {
    out.truncated = visit_files(dir, &mut |path, name, size| {
        if is_supported(path) {
            if let Some(rel) = to_rel(root, path) {
                let mut np = path.to_path_buf().into_os_string();
                np.push(NOTES_SUFFIX);
                out.docs.push(DocEntry {
                    path: rel,
                    has_notes: Path::new(&np).exists(),
                    size,
                });
            }
        } else if let Some(doc) = doc_of_notes(path, name) {
            // 対応する資料が無いノートファイル
            if fs::symlink_metadata(&doc).is_err()
                && let Some(rel) = to_rel(root, &doc)
            {
                out.orphans.push(OrphanNotes {
                    path: rel,
                    note_count: count_notes(path, size),
                });
            }
        }
    });
}

fn collect_notes(root: &Path) -> Vec<NotesEntry> {
    let mut out = Vec::new();
    visit_files(root, &mut |path, name, size| {
        let Some(doc) = doc_of_notes(path, name) else { return };
        let Some(rel) = to_rel(root, &doc) else { return };
        let json = (size <= MAX_NOTES_FILE_SIZE)
            .then(|| fs::read_to_string(path).ok())
            .flatten();
        out.push(NotesEntry {
            path: rel,
            json,
            doc_exists: fs::symlink_metadata(&doc).is_ok(),
        });
    });
    out.sort_by_key(|e| e.path.to_lowercase());
    out
}

#[tauri::command]
pub(crate) async fn list_documents(state: State<'_, FolderState>, root: String) -> Result<DocList, String> {
    let (root_path, _) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !root_path.is_dir() {
            return Err(format!("フォルダが見つかりません: {root}"));
        }
        let mut out = DocList {
            docs: Vec::new(),
            orphans: Vec::new(),
            truncated: false,
        };
        walk(&root_path, &root_path, &mut out);
        out.docs.sort_by_key(|d| d.path.to_lowercase());
        out.orphans.sort_by_key(|o| o.path.to_lowercase());
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// フォルダ内のすべてのノートファイルを読む（フォルダ全体の宿題・質問ボード用）。
/// 中身の検証はフロントエンドの parseNotesFile で行う
#[tauri::command]
pub(crate) async fn list_all_notes(state: State<'_, FolderState>, root: String) -> Result<Vec<NotesEntry>, String> {
    let (root_path, _) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !root_path.is_dir() {
            return Err(format!("フォルダが見つかりません: {root}"));
        }
        Ok(collect_notes(&root_path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn read_document(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
) -> Result<DocContent, String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_existing(&root_path, &canon, &rel)?
            .ok_or_else(|| format!("資料が見つかりません: {rel}"))?;
        let bytes = read_file_bounded(&path, MAX_TEXT_DOC_SIZE, &format!("資料「{rel}」"))?;
        // ハッシュは生のバイト列から（文字コードの判定結果が変わっても旧版扱いにならない）
        let sha256 = hex::encode(Sha256::digest(&bytes));
        let (content, encoding) = decode_text(&bytes);
        Ok(DocContent {
            content,
            sha256,
            encoding: encoding.to_string(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// バイナリ資料（.docx など）をそのまま返す。解析はフロントエンド側で行う。
#[tauri::command]
pub(crate) async fn read_document_bytes(
    state: State<'_, FolderState>,
    root: String,
    rel: String,
) -> Result<Response, String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = resolve_existing(&root_path, &canon, &rel)?
            .ok_or_else(|| format!("資料が見つかりません: {rel}"))?;
        let bytes = read_file_bounded(&path, MAX_BINARY_DOC_SIZE, &format!("資料「{rel}」"))?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// フォルダ直下の設定ファイルを読む（無ければ None）。
#[tauri::command]
pub(crate) async fn read_config(state: State<'_, FolderState>, root: String) -> Result<Option<String>, String> {
    let (root_path, canon) = checked_root(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = resolve_existing(&root_path, &canon, CONFIG_FILE)? else {
            return Ok(None);
        };
        read_string_bounded(&path, MAX_NOTES_FILE_SIZE, "設定ファイル").map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// git の user.name（ノートを書いた人の名前の既定値）。git が無い・名前が設定されていなければ None。
/// root を渡すと、そのフォルダの git の設定（リポジトリごとの名前）も見る。
#[tauri::command]
pub(crate) async fn git_user_name(state: State<'_, FolderState>, root: Option<String>) -> Result<Option<String>, String> {
    let root_path = match root {
        Some(r) => Some(checked_root(&state, &r)?.0),
        None => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = std::process::Command::new("git");
        cmd.args(["config", "--get", "user.name"]);
        if let Some(root_path) = root_path {
            cmd.current_dir(root_path);
        }
        // コンソールのウィンドウを一瞬出さない（CREATE_NO_WINDOW）
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        Ok(cmd
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::temp_dir;

    #[test]
    fn walk_finds_orphan_notes() {
        let root = temp_dir("orphans");
        fs::write(root.join("a.md"), "x").unwrap();
        fs::write(root.join("a.md.notes.json"), r#"{"notes":[{},{}]}"#).unwrap();
        fs::write(root.join("sub/gone.docx.notes.json"), r#"{"notes":[{}]}"#).unwrap();
        fs::write(root.join("broken.md.notes.json"), "{").unwrap();
        // 対応形式でない資料のノート・競合の退避ファイルは対象外
        fs::write(root.join("x.txt.notes.json"), "{}").unwrap();
        fs::write(root.join("a.md.notes.conflict-20261117-000000.json"), "{}").unwrap();
        let mut out = DocList {
            docs: Vec::new(),
            orphans: Vec::new(),
            truncated: false,
        };
        walk(&root, &root, &mut out);
        out.orphans.sort_by(|a, b| a.path.cmp(&b.path));
        let orphans: Vec<_> = out.orphans.iter().map(|o| (o.path.as_str(), o.note_count)).collect();
        assert_eq!(orphans, vec![("broken.md", None), ("sub/gone.docx", Some(1))]);
        assert_eq!(out.docs.len(), 1);
        assert!(out.docs[0].has_notes);
        assert_eq!(out.docs[0].size, 1);
        assert!(!out.truncated);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn collect_notes_reads_all_notes_files() {
        let root = temp_dir("collect");
        fs::write(root.join("a.md"), "x").unwrap();
        fs::write(root.join("a.md.notes.json"), "A").unwrap();
        fs::write(root.join("sub/gone.docx.notes.json"), "G").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/h.md.notes.json"), "H").unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/n.md.notes.json"), "N").unwrap();
        fs::write(root.join("x.txt.notes.json"), "X").unwrap();
        fs::write(root.join("a.md.notes.conflict-20261117-000000.json"), "C").unwrap();
        let got: Vec<_> = collect_notes(&root)
            .into_iter()
            .map(|e| (e.path, e.json, e.doc_exists))
            .collect();
        assert_eq!(
            got,
            vec![
                ("a.md".to_string(), Some("A".to_string()), true),
                ("sub/gone.docx".to_string(), Some("G".to_string()), false),
            ]
        );
        let _ = fs::remove_dir_all(&root);
    }
}
