//! 資料メモ かきこみ — バックエンド
//!
//! 非破壊の原則: 資料ファイルは読み取りのみ。書き込みは `<資料名>.notes.json` と、
//! 保存ダイアログで利用者が選んだ議事録の `.md` に限定する。
//! （ほかに、アプリの設定フォルダの許可リストと、アプリのキャッシュフォルダの PDF の描画結果を書く）

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

const NOTES_SUFFIX: &str = ".notes.json";
const CONFIG_FILE: &str = ".document-memo-kakikomi.json";
const SUPPORTED_EXT: &[&str] = &["md", "markdown", "docx", "pptx", "xlsx", "xlsm", "xls", "pdf"];
const SKIP_DIRS: &[&str] = &["node_modules", "target", "dist"];
/// ディレクトリ走査の深さ上限・エントリ数上限（スタックオーバーフローや巨大フォルダでの暴走を防ぐ）
const MAX_WALK_DEPTH: usize = 32;
const MAX_WALK_ENTRIES: usize = 50_000;
/// 1 ファイルあたりの読み込みサイズ上限（メモリ逼迫・WebView2 クラッシュを防ぐ）
const MAX_TEXT_DOC_SIZE: u64 = 20 * 1024 * 1024;
const MAX_BINARY_DOC_SIZE: u64 = 100 * 1024 * 1024;
const MAX_NOTES_FILE_SIZE: u64 = 16 * 1024 * 1024;

/// いま開いている資料フォルダ。各コマンドはここに登録された root に対してのみ動く。
struct OpenFolder {
    /// フロントエンドから渡された root（そのままの文字列。照合に使う）
    root: String,
    /// 正規化した絶対パス（シンボリックリンク等でフォルダ外に出ていないかの判定に使う）
    canon: PathBuf,
    _watcher: RecommendedWatcher,
}

#[derive(Default)]
struct FolderState(Arc<Mutex<Option<OpenFolder>>>);

/// 登録済みのフォルダと一致する root か確認し、(root のパス, 正規化したパス) を返す。
fn checked_root(state: &FolderState, root: &str) -> Result<(PathBuf, PathBuf), String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "内部エラー（状態をロックできません）".to_string())?;
    match guard.as_ref() {
        Some(f) if f.root == root => Ok((PathBuf::from(&f.root), f.canon.clone())),
        _ => Err(format!("開いていないフォルダへのアクセスです: {root}")),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocEntry {
    /// ルートからの相対パス（区切りは `/`）
    path: String,
    has_notes: bool,
    /// ファイルサイズ（バイト）
    size: u64,
}

/// 対応する資料が見つからない（資料のリネーム・移動・削除で取り残された）ノートファイル
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OrphanNotes {
    /// 元の資料のルートからの相対パス（ノートファイルのパスから `.notes.json` を除いたもの）
    path: String,
    /// ノートの件数（読めなければ None）
    note_count: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocList {
    docs: Vec<DocEntry>,
    orphans: Vec<OrphanNotes>,
    /// 走査の深さ上限または件数上限に達して一部を省略したか
    truncated: bool,
}

#[derive(Serialize)]
struct DocContent {
    content: String,
    sha256: String,
    /// 判定した文字コード（"UTF-8" / "Shift_JIS" / "EUC-JP" など。WHATWG の名前）
    encoding: String,
}

/// テキスト資料のバイト列を文字コードを判定して文字列にする。
/// 1. BOM があればそれに従う（UTF-8 / UTF-16LE / UTF-16BE）
/// 2. UTF-8 として正しければ UTF-8
/// 3. それ以外は内容から推定（Shift_JIS・EUC-JP など）。ほぼ UTF-8 で一部だけ壊れている場合は UTF-8 のまま読む
fn decode_text(bytes: &[u8]) -> (String, &'static str) {
    use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
    use encoding_rs::Encoding;

    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        let (s, _) = enc.decode_without_bom_handling(&bytes[bom_len..]);
        return (s.into_owned(), enc.name());
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_owned(), encoding_rs::UTF_8.name());
    }
    // 一部だけ壊れた UTF-8（途中で切れた・1 バイト混入など）。
    // Shift_JIS などの文字列を UTF-8 として読むとほぼすべて不正になるので、正しく読めた非 ASCII 文字が十分多ければ UTF-8 とみなす
    let lossy = String::from_utf8_lossy(bytes);
    let (mut good, mut bad) = (0usize, 0usize);
    for c in lossy.chars() {
        match c {
            '\u{FFFD}' => bad += 1,
            c if !c.is_ascii() => good += 1,
            _ => {}
        }
    }
    if good >= bad * 4 {
        return (lossy.into_owned(), encoding_rs::UTF_8.name());
    }
    // ISO-2022-JP は 7 ビットなので UTF-8 として正しく、ここには来ない
    let mut det = EncodingDetector::new(Iso2022JpDetection::Deny);
    det.feed(bytes, true);
    let enc = det.guess(None, Utf8Detection::Allow);
    let (s, _) = enc.decode_without_bom_handling(bytes);
    (s.into_owned(), enc.name())
}

/// 相対パスをルート配下に解決する。`..` や絶対パスは拒否。
fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel_path
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("不正なパスです: {rel}"));
    }
    Ok(root.join(rel_path))
}

/// 実在するパスについて、シンボリックリンク等をたどった先がフォルダ（正規化済み canon）の中か確認する。
fn ensure_inside(canon: &Path, path: &Path) -> Result<(), String> {
    let real = fs::canonicalize(path).map_err(|e| format!("パスを確認できません: {e}"))?;
    if real.starts_with(canon) {
        Ok(())
    } else {
        Err(format!("資料フォルダの外を指すパスです: {}", path.display()))
    }
}

/// 読み取り用: ルート配下に解決し、実在すればフォルダ内か確認する。無ければ None。
fn resolve_existing(root: &Path, canon: &Path, rel: &str) -> Result<Option<PathBuf>, String> {
    let path = resolve(root, rel)?;
    if !path.exists() {
        return Ok(None);
    }
    ensure_inside(canon, &path)?;
    Ok(Some(path))
}

/// 書き込み用: 親フォルダがフォルダ内か確認する（ファイル自体はまだ無くてよい）。
fn resolve_for_write(root: &Path, canon: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = resolve(root, rel)?;
    let parent = path.parent().ok_or_else(|| format!("不正なパスです: {rel}"))?;
    ensure_inside(canon, parent)?;
    Ok(path)
}

fn notes_rel(rel: &str) -> String {
    format!("{rel}{NOTES_SUFFIX}")
}

fn to_rel(root: &Path, p: &Path) -> Option<String> {
    let rel = p.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    Some(parts.join("/"))
}

fn is_supported(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| SUPPORTED_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn format_size_mb(bytes: u64) -> String {
    let mb = bytes as f64 / (1024.0 * 1024.0);
    if mb >= 10.0 {
        format!("{mb:.0} MB")
    } else {
        format!("{mb:.1} MB")
    }
}

fn read_file_bounded(path: &Path, limit: u64, label: &str) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{label}を読めません: {e}"))?;
    if meta.len() > limit {
        return Err(format!(
            "{label}のサイズが大きすぎます（{} / 上限 {}）",
            format_size_mb(meta.len()),
            format_size_mb(limit)
        ));
    }
    fs::read(path).map_err(|e| format!("{label}を読めません: {e}"))
}

fn read_string_bounded(path: &Path, limit: u64, label: &str) -> Result<String, String> {
    let bytes = read_file_bounded(path, limit, label)?;
    String::from_utf8(bytes).map_err(|e| format!("{label}を読めません: {e}"))
}

/// ノートファイルに含まれるノートの件数（上限超過のファイルは読まない）
fn count_notes(path: &Path, size: u64) -> Option<usize> {
    if size > MAX_NOTES_FILE_SIZE {
        return None;
    }
    let json: serde_json::Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    json.get("notes")?.as_array().map(Vec::len)
}

/// フォルダ内のファイルを反復的にたどる（隠しファイル・Word のロックファイル (~$xxx.docx)・SKIP_DIRS・
/// シンボリックリンク／ジャンクションは除外）。
/// スタックオーバーフローや巨大フォルダでの暴走を防ぐため、深さ・走査件数に上限を設ける。
/// 上限に達して一部を省略した場合は true を返す。
fn visit_files_bounded(
    dir: &Path,
    max_depth: usize,
    max_entries: usize,
    f: &mut impl FnMut(&Path, &str, u64),
) -> bool {
    let mut stack: Vec<(PathBuf, usize)> = vec![(dir.to_path_buf(), 0)];
    let mut seen = 0usize;
    let mut truncated = false;

    while let Some((cur, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            if seen >= max_entries {
                truncated = true;
                return truncated;
            }
            seen += 1;

            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.starts_with("~$") {
                continue;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            if ft.is_dir() {
                if !SKIP_DIRS.contains(&name.as_str()) {
                    if depth < max_depth {
                        stack.push((path, depth + 1));
                    } else {
                        truncated = true;
                    }
                }
            } else if ft.is_file() {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                f(&path, &name, size);
            }
        }
    }
    truncated
}

fn visit_files(dir: &Path, f: &mut impl FnMut(&Path, &str, u64)) -> bool {
    visit_files_bounded(dir, MAX_WALK_DEPTH, MAX_WALK_ENTRIES, f)
}

/// ファイル監視イベントをフロントエンドへ送るべきか。
/// フォルダ直下の設定ファイル（.document-memo-kakikomi.json）は通知対象とし、
/// それ以外の隠しファイル／隠しフォルダ（.git 等）・SKIP_DIRS（node_modules 等）・
/// 一時ファイル（*.tmp）・Office ロックファイル（~$*）は除外する。
fn should_emit_fs_change(rel: &str) -> bool {
    if rel == CONFIG_FILE {
        return true;
    }
    if rel.is_empty() || rel.ends_with(".tmp") {
        return false;
    }
    for seg in rel.split('/') {
        if seg.is_empty()
            || seg.starts_with('.')
            || seg.starts_with("~$")
            || SKIP_DIRS.contains(&seg)
        {
            return false;
        }
    }
    true
}

/// ノートファイルのパスから、対応形式の資料のパスを求める（ノートファイルでなければ None）
fn doc_of_notes(path: &Path, name: &str) -> Option<PathBuf> {
    let doc = path.with_file_name(name.strip_suffix(NOTES_SUFFIX)?);
    is_supported(&doc).then_some(doc)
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

/// フォルダ内のノートファイル 1 つ分（宿題・質問ボード用）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NotesEntry {
    /// 資料のルートからの相対パス（ノートファイルのパスから `.notes.json` を除いたもの）
    path: String,
    /// ノートファイルの内容（読めなければ None）
    json: Option<String>,
    /// 対応する資料があるか（無ければ孤立したノート）
    doc_exists: bool,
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
async fn list_documents(state: State<'_, FolderState>, root: String) -> Result<DocList, String> {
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
async fn list_all_notes(state: State<'_, FolderState>, root: String) -> Result<Vec<NotesEntry>, String> {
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
async fn read_document(state: State<'_, FolderState>, root: String, rel: String) -> Result<DocContent, String> {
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
async fn read_document_bytes(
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

#[tauri::command]
async fn read_notes(state: State<'_, FolderState>, root: String, rel: String) -> Result<Option<String>, String> {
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

/// フォルダ直下の設定ファイルを読む（無ければ None）。
#[tauri::command]
async fn read_config(state: State<'_, FolderState>, root: String) -> Result<Option<String>, String> {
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
async fn git_user_name(state: State<'_, FolderState>, root: Option<String>) -> Result<Option<String>, String> {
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

/// ノートファイルをアトミックに書き込む（一時ファイル → rename）。
/// ディスク上の内容が expected と異なる（外部で変更された）ときは書き込まず `NOTES_CONFLICT` を返す。
#[tauri::command]
async fn write_notes(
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
async fn write_notes_backup(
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
async fn delete_orphan_notes(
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

/// 書き出すファイルの形式（保存ダイアログの題名・ファイルの種類、使える拡張子。先頭が既定）
#[derive(Clone, Copy)]
struct ExportFormat {
    title: &'static str,
    filter: &'static str,
    exts: &'static [&'static str],
    ext_error: &'static str,
}

const MINUTES_FORMAT: ExportFormat = ExportFormat {
    title: "議事録を保存",
    filter: "Markdown",
    exts: &["md", "markdown", "txt"],
    ext_error: "議事録は .md（または .txt）で保存してください",
};

const STUDY_NOTE_FORMAT: ExportFormat = ExportFormat {
    title: "まとめノートを保存",
    filter: "Markdown",
    exts: &["md", "markdown", "txt"],
    ext_error: "まとめノートは .md（または .txt）で保存してください",
};

/// 宿題・質問ボードの書き出し（`save_export` の format）
fn board_export_format(format: &str) -> Result<ExportFormat, String> {
    match format {
        "csv" => Ok(ExportFormat { title: "CSV を保存", filter: "CSV", exts: &["csv"], ext_error: "CSV は .csv で保存してください" }),
        "issue" => Ok(ExportFormat {
            title: "Issue 用 Markdown を保存",
            filter: "Markdown",
            exts: &["md", "markdown", "txt"],
            ext_error: "Issue 用 Markdown は .md（または .txt）で保存してください",
        }),
        _ => Err(format!("書き出しの形式が分かりません: {format}")),
    }
}

/// 書き出しの保存先を確かめる。拡張子が無ければ既定の拡張子を付ける。
/// ノートを付けている資料（`<path>.notes.json` がある）や書き出し元の資料は上書きしない。
fn export_target(path: PathBuf, format: &ExportFormat, source_doc: Option<&Path>) -> Result<PathBuf, String> {
    let path = if path.extension().is_none() { path.with_extension(format.exts[0]) } else { path };
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !format.exts.contains(&ext.as_str()) {
        return Err(format.ext_error.to_string());
    }
    let mut notes = path.clone().into_os_string();
    notes.push(NOTES_SUFFIX);
    let same_as_source = match (fs::canonicalize(&path), source_doc.map(fs::canonicalize)) {
        (Ok(a), Some(Ok(b))) => a == b,
        _ => false,
    };
    if same_as_source || Path::new(&notes).exists() {
        return Err(format!(
            "ノートを付けている資料には上書きできません: {}",
            path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        ));
    }
    Ok(path)
}

/// 保存ダイアログで選んだ場所に content を書き出す。保存先はフロントエンドから受け取らず、ここで出したダイアログの結果だけを使う。
/// 保存したファイルのパスを返す（キャンセルしたら None）。
async fn save_with_dialog(
    app: &AppHandle,
    window: &tauri::Window,
    dir: &Path,
    file_name: &str,
    format: ExportFormat,
    source_doc: Option<PathBuf>,
    content: String,
) -> Result<Option<String>, String> {
    // 非ブロッキングのコールバック版を使い、チャネル断によるパニックや Tokio ワーカースレッドの専有を避ける。
    // 親ウィンドウを指定して、アプリの後ろに隠れないようにする（モーダルになる）
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    app.dialog()
        .file()
        .set_parent(window)
        .set_title(format.title)
        .set_directory(dir)
        .set_file_name(file_name)
        .add_filter(format.filter, &format.exts[..1])
        .save_file(move |picked| {
            let _ = tx.try_send(picked);
        });
    let Some(picked) = rx.recv().await.flatten() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| format!("保存先を扱えません: {e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = export_target(path, &format, source_doc.as_deref())?;
        fs::write(&path, content.as_bytes()).map_err(|e| format!("保存に失敗しました: {e}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 議事録（kind が "study" ならまとめノート）の Markdown を、保存ダイアログで選んだ場所に書き出す（既定は資料と同じフォルダ）。
#[tauri::command]
async fn save_minutes(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, FolderState>,
    root: String,
    rel: String,
    file_name: String,
    content: String,
    kind: Option<String>,
) -> Result<Option<String>, String> {
    let format = match kind.as_deref() {
        None | Some("minutes") => MINUTES_FORMAT,
        Some("study") => STUDY_NOTE_FORMAT,
        Some(k) => return Err(format!("書き出しの種類が不正です: {k}")),
    };
    let (root_path, canon) = checked_root(&state, &root)?;
    let (source, dir) = tauri::async_runtime::spawn_blocking(move || {
        let source = resolve_existing(&root_path, &canon, &rel)?
            .ok_or_else(|| format!("資料が見つかりません: {rel}"))?;
        let dir = source.parent().map(Path::to_path_buf).unwrap_or(root_path);
        Ok::<_, String>((source, dir))
    })
    .await
    .map_err(|e| e.to_string())??;
    save_with_dialog(&app, &window, &dir, &file_name, format, Some(source), content).await
}

/// フォルダ全体の宿題・質問の書き出し（format は "csv" か "issue"）を、保存ダイアログで選んだ場所に書き出す（既定は資料フォルダ）。
#[tauri::command]
async fn save_export(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, FolderState>,
    root: String,
    format: String,
    file_name: String,
    content: String,
) -> Result<Option<String>, String> {
    let (root_path, _) = checked_root(&state, &root)?;
    let format = board_export_format(&format)?;
    save_with_dialog(&app, &window, &root_path, &file_name, format, None, content).await
}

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
async fn list_allowed_folders(app: AppHandle) -> Result<Vec<String>, String> {
    let path = allowed_folders_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || Ok(read_allowed_folders(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// 指定したフォルダを「最近開いたフォルダ」の許可一覧から外し、更新後の一覧を返す。
#[tauri::command]
async fn remove_allowed_folder(app: AppHandle, root: String) -> Result<Vec<String>, String> {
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
async fn pick_folder(app: AppHandle, window: tauri::Window) -> Result<Option<String>, String> {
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
async fn open_folder(app: AppHandle, state: State<'_, FolderState>, root: String) -> Result<(), String> {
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

// ---------- PDF の描画結果のキャッシュ ----------

/// PDF のページ画像と文字の層を、アプリのキャッシュフォルダ（Windows では `%LOCALAPPDATA%\<identifier>`）に置く。
/// 資料フォルダ（共有フォルダのことが多い）には書かない。1 つの PDF の 1 つの版につき 1 つのフォルダ。
const PDF_CACHE_DIR: &str = "pdf-cache";
/// キャッシュ全体の上限。超えたら、最後に開いたのが古い PDF のものから消す
const PDF_CACHE_LIMIT: u64 = 512 * 1024 * 1024;
/// 1 ファイルの上限（A0 の図面を 144dpi で描いても数十 MB に収まる）
const PDF_CACHE_MAX_FILE: usize = 64 * 1024 * 1024;
const PDF_CACHE_TEXT: &str = "text.json";

fn pdf_cache_base(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|d| d.join(PDF_CACHE_DIR))
        .map_err(|e| format!("キャッシュフォルダが見つかりません: {e}"))
}

/// キャッシュのファイルの場所。key は 64 桁の 16 進（小文字）、name は text.json か p<ページ番号>.png に限る
/// （WebView から任意のパスを読み書きされないようにする）。
fn pdf_cache_file(base: &Path, key: &str, name: &str) -> Result<PathBuf, String> {
    let key_ok = key.len() == 64 && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let page_ok = name
        .strip_prefix('p')
        .and_then(|n| n.strip_suffix(".png"))
        .is_some_and(|n| (1..=6).contains(&n.len()) && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit()));
    if !key_ok || !(name == PDF_CACHE_TEXT || page_ok) {
        return Err(format!("キャッシュの名前が正しくありません: {key}/{name}"));
    }
    Ok(base.join(key).join(name))
}

/// キャッシュを読む。無ければ空を返す（ページ画像も文字の層も空にはならない）。
/// 文字の層を読んだ（＝PDF を開き直した）ら、更新日時を今にして（古いものから消すときの「最後に開いた日時」）、
/// 上限を超えた分を消す（前に開いていた間にページ画像が増えた分も、次に開いたときに片付く）。
fn pdf_cache_read(base: &Path, key: &str, name: &str, limit: u64) -> Result<Vec<u8>, String> {
    let path = pdf_cache_file(base, key, name)?;
    match fs::read(&path) {
        Ok(bytes) => {
            if name == PDF_CACHE_TEXT {
                if let Ok(f) = fs::File::options().write(true).open(&path) {
                    let _ = f.set_modified(std::time::SystemTime::now());
                }
                evict_pdf_cache(base, key, limit);
            }
            Ok(bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("キャッシュを読めません: {e}")),
    }
}

/// キャッシュに書く（一時ファイルに書いてから置き換えるので、読みかけの壊れたファイルは残らない）。
/// 文字の層（＝新しく開いた PDF）を書いたときに、上限を超えた分を古いものから消す。
fn pdf_cache_write(base: &Path, key: &str, name: &str, data: &[u8], limit: u64) -> Result<(), String> {
    let path = pdf_cache_file(base, key, name)?;
    if data.is_empty() || data.len() > PDF_CACHE_MAX_FILE {
        return Err(format!("キャッシュに書けない大きさです: {} バイト", data.len()));
    }
    let dir = path.parent().ok_or("キャッシュの場所が正しくありません")?;
    fs::create_dir_all(dir).map_err(|e| format!("キャッシュを書けません: {e}"))?;
    // 同じページを同時に書いても混ざらないよう、一時ファイルの名前は書くたびに変える
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!("{name}.{}-{seq}.tmp", std::process::id()));
    if let Err(e) = fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, &path)) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("キャッシュを書けません: {e}"));
    }
    if name == PDF_CACHE_TEXT {
        evict_pdf_cache(base, key, limit);
    }
    Ok(())
}

/// キャッシュ全体が limit を超えていたら、最後に開いた日時（text.json の更新日時）が古い PDF のものから消す。
/// keep（いま開いた PDF）は消さない。
fn evict_pdf_cache(base: &Path, keep: &str, limit: u64) {
    let Ok(entries) = fs::read_dir(base) else { return };
    let mut dirs: Vec<(std::time::SystemTime, u64, PathBuf)> = Vec::new();
    let mut total = 0u64;
    for e in entries.flatten() {
        let dir = e.path();
        if !dir.is_dir() {
            continue;
        }
        let size: u64 = fs::read_dir(&dir)
            .map(|it| it.flatten().filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum())
            .unwrap_or(0);
        total += size;
        if e.file_name() == keep {
            continue;
        }
        let used = fs::metadata(dir.join(PDF_CACHE_TEXT))
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        dirs.push((used, size, dir));
    }
    dirs.sort_by_key(|(used, _, _)| *used);
    for (_, size, dir) in dirs {
        if total <= limit {
            break;
        }
        if fs::remove_dir_all(&dir).is_ok() {
            total -= size;
        }
    }
}

#[tauri::command]
async fn pdf_cache_get(app: AppHandle, key: String, name: String) -> Result<Response, String> {
    let base = pdf_cache_base(&app)?;
    // ファイルの読み書き（と古いものの削除）は、ほかのコマンドを待たせないよう別のスレッドで行う
    tauri::async_runtime::spawn_blocking(move || pdf_cache_read(&base, &key, &name, PDF_CACHE_LIMIT))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// 中身はバイト列のまま受け取る（JSON の数値の配列にすると大きい画像で遅い）。key と name はヘッダーで渡す。
#[tauri::command]
async fn pdf_cache_put(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("キャッシュの中身はバイト列で渡してください".into());
    };
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| format!("{k} がありません"))
    };
    let (key, name) = (header("x-cache-key")?, header("x-cache-name")?);
    let base = pdf_cache_base(&app)?;
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || pdf_cache_write(&base, &key, &name, &data, PDF_CACHE_LIMIT))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- 資料内画像のカスタムプロトコル (docasset) ----------

/// `docasset` プロトコルで配信する 1 画像の上限（64 MB）
const DOC_ASSET_MAX_FILE: u64 = 64 * 1024 * 1024;

/// URL パスのパーセントエンコードを UTF-8 文字列へ戻す（不正なエスケープや非 UTF-8 は拒否）
fn decode_percent(input: &str) -> Result<String, &'static str> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("不正な URL エンコードです");
            }
            let hi = (bytes[i + 1] as char).to_digit(16).ok_or("不正な URL エンコードです")?;
            let lo = (bytes[i + 2] as char).to_digit(16).ok_or("不正な URL エンコードです")?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "UTF-8 ではないパスです")
}

/// `docasset` プロトコルで配信を許可する画像拡張子と MIME タイプ
fn doc_asset_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

/// いま開いている資料フォルダ配下の画像だけを読む。
/// - フォルダ外への参照（`..`・絶対パス・シンボリックリンク経由）と非画像ファイルは 403
/// - シンボリックリンク先の拡張子も含めて画像ファイルのみ許可する
/// - 存在しない画像は 404
fn read_doc_asset(root: &Path, canon: &Path, uri_path: &str) -> Result<(Vec<u8>, &'static str), (u16, &'static str)> {
    let raw = uri_path.strip_prefix('/').unwrap_or(uri_path);
    let rel = decode_percent(raw).map_err(|_| (400, "invalid path"))?;
    if rel.is_empty() || rel.contains('\\') {
        return Err((403, "forbidden"));
    }
    let path = match resolve_existing(root, canon, &rel) {
        Ok(Some(p)) => p,
        Ok(None) => return Err((404, "not found")),
        Err(_) => return Err((403, "forbidden")),
    };
    // シンボリックリンクの場合はリンク先の実体パスでフォルダ内・拡張子を検証する
    let real = fs::canonicalize(&path).map_err(|_| (403, "forbidden"))?;
    if !real.starts_with(canon) {
        return Err((403, "forbidden"));
    }
    let Some(mime) = doc_asset_mime(&real) else {
        return Err((403, "unsupported asset"));
    };
    let meta = fs::metadata(&real).map_err(|_| (500, "read error"))?;
    if !meta.is_file() || meta.len() > DOC_ASSET_MAX_FILE {
        return Err((403, "forbidden"));
    }
    let bytes = fs::read(&real).map_err(|_| (500, "read error"))?;
    Ok((bytes, mime))
}

fn doc_asset_error_response(status: u16, msg: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(FolderState::default())
        .register_asynchronous_uri_scheme_protocol("docasset", |ctx, request, responder| {
            if request.method() != tauri::http::Method::GET {
                responder.respond(doc_asset_error_response(405, "method not allowed"));
                return;
            }
            let current = ctx
                .app_handle()
                .state::<FolderState>()
                .0
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|f| (PathBuf::from(&f.root), f.canon.clone())));
            let Some((root_path, canon)) = current else {
                responder.respond(doc_asset_error_response(403, "folder not open"));
                return;
            };
            let uri_path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                let result = tauri::async_runtime::spawn_blocking(move || {
                    read_doc_asset(&root_path, &canon, &uri_path)
                })
                .await;
                let resp = match result {
                    Ok(Ok((bytes, mime))) => {
                        let mut b = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", mime)
                            .header("Cache-Control", "no-store")
                            .header("X-Content-Type-Options", "nosniff");
                        if mime == "image/svg+xml" {
                            b = b.header("Content-Security-Policy", "default-src 'none'; sandbox");
                        }
                        b.body(bytes).unwrap()
                    }
                    Ok(Err((status, msg))) => doc_asset_error_response(status, msg),
                    Err(_) => doc_asset_error_response(500, "internal error"),
                };
                responder.respond(resp);
            });
        })
        .invoke_handler(tauri::generate_handler![
            list_documents,
            list_all_notes,
            read_document,
            read_document_bytes,
            read_notes,
            read_config,
            git_user_name,
            write_notes,
            write_notes_backup,
            delete_orphan_notes,
            save_minutes,
            save_export,
            pick_folder,
            open_folder,
            list_allowed_folders,
            remove_allowed_folder,
            pdf_cache_get,
            pdf_cache_put
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("document-memo-kakikomi-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("sub")).unwrap();
        d
    }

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
    }

    #[test]
    fn resolve_rejects_parent_and_absolute() {
        let root = Path::new("root");
        assert!(resolve(root, "a/b.md").is_ok());
        assert!(resolve(root, "../x.md").is_err());
        assert!(resolve(root, "a/../../x.md").is_err());
        assert!(resolve(root, "./a.md").is_err());
        #[cfg(windows)]
        assert!(resolve(root, "C:\\x.md").is_err());
        #[cfg(unix)]
        assert!(resolve(root, "/etc/passwd").is_err());
    }

    #[test]
    fn export_target_refuses_annotated_documents() {
        let root = temp_dir("minutes");
        let doc = root.join("資料.docx");
        fs::write(&doc, "x").unwrap();
        let m = &MINUTES_FORMAT;
        // 拡張子が無ければ .md を付ける
        assert_eq!(export_target(root.join("議事録"), m, Some(&doc)).unwrap(), root.join("議事録.md"));
        assert!(export_target(root.join("議事録.md"), m, Some(&doc)).is_ok());
        // ノートを付けている資料・書き出し元の資料・資料の形式には書かない
        fs::write(root.join("spec.md"), "y").unwrap();
        fs::write(root.join("spec.md.notes.json"), "{}").unwrap();
        assert!(export_target(root.join("spec.md"), m, Some(&doc)).is_err());
        assert!(export_target(doc.clone(), m, Some(&doc)).is_err());
        assert!(export_target(root.join("a.xlsx"), m, Some(&doc)).is_err());
    }

    #[test]
    fn board_export_formats() {
        let root = temp_dir("export");
        let csv = board_export_format("csv").unwrap();
        let issue = board_export_format("issue").unwrap();
        assert!(board_export_format("exe").is_err());
        assert_eq!(export_target(root.join("宿題"), &csv, None).unwrap(), root.join("宿題.csv"));
        assert!(export_target(root.join("宿題.md"), &csv, None).is_err());
        assert_eq!(export_target(root.join("宿題"), &issue, None).unwrap(), root.join("宿題.md"));
        assert!(export_target(root.join("宿題.csv"), &issue, None).is_err());
        // ノートを付けている CSV の資料には上書きしない
        fs::write(root.join("data.csv"), "a,b").unwrap();
        fs::write(root.join("data.csv.notes.json"), "{}").unwrap();
        assert!(export_target(root.join("data.csv"), &csv, None).is_err());
    }

    #[test]
    fn resolve_existing_and_for_write_stay_inside() {
        let root = temp_dir("inside");
        let canon = fs::canonicalize(&root).unwrap();
        fs::write(root.join("sub/a.md"), "x").unwrap();

        assert!(resolve_existing(&root, &canon, "sub/a.md").unwrap().is_some());
        assert!(resolve_existing(&root, &canon, "sub/none.md").unwrap().is_none());
        assert!(resolve_for_write(&root, &canon, "sub/a.md.notes.json").is_ok());
        // 親フォルダが存在しない書き込みは拒否
        assert!(resolve_for_write(&root, &canon, "nodir/a.md.notes.json").is_err());

        // 正規化したパスが root の外なら拒否
        let other = temp_dir("other");
        fs::write(other.join("b.md"), "y").unwrap();
        assert!(ensure_inside(&canon, &other.join("b.md")).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&other);
    }

    const JA: &str = "# 仕様書\n\nこれは日本語で書かれた資料です。文字コードを自動で判定して、正しく表示できることを確認します。\n";

    #[test]
    fn decode_text_utf8_and_bom() {
        assert_eq!(decode_text(JA.as_bytes()), (JA.to_string(), "UTF-8"));
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(JA.as_bytes());
        assert_eq!(decode_text(&bom), (JA.to_string(), "UTF-8"));
        let mut u16 = vec![0xFF, 0xFE];
        u16.extend(JA.encode_utf16().flat_map(|c| c.to_le_bytes()));
        assert_eq!(decode_text(&u16), (JA.to_string(), "UTF-16LE"));
    }

    #[test]
    fn decode_text_detects_japanese_legacy_encodings() {
        for enc in [encoding_rs::SHIFT_JIS, encoding_rs::EUC_JP] {
            let (bytes, _, _) = enc.encode(JA);
            assert_eq!(decode_text(&bytes), (JA.to_string(), enc.name()));
        }
    }

    #[test]
    fn decode_text_mostly_utf8_stays_utf8() {
        let mut bytes = JA.as_bytes().to_vec();
        bytes.push(0xFF);
        let (s, enc) = decode_text(&bytes);
        assert_eq!(enc, "UTF-8");
        assert!(s.starts_with(JA));
    }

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
    fn visit_files_bounded_respects_depth_and_entry_limits() {
        let root = temp_dir("walk-limits");
        fs::create_dir_all(root.join("a/b/c")).unwrap();
        fs::write(root.join("top.md"), "1").unwrap();
        fs::write(root.join("a/d1.md"), "2").unwrap();
        fs::write(root.join("a/b/d2.md"), "3").unwrap();
        fs::write(root.join("a/b/c/d3.md"), "4").unwrap();

        let mut found = Vec::new();
        let truncated = visit_files_bounded(&root, 1, 100, &mut |_, name, _| found.push(name.to_string()));
        assert!(truncated);
        assert!(found.contains(&"top.md".to_string()));
        assert!(found.contains(&"d1.md".to_string()));
        assert!(!found.contains(&"d2.md".to_string()));

        let mut limited = Vec::new();
        let truncated_entries = visit_files_bounded(&root, 10, 2, &mut |_, name, _| limited.push(name.to_string()));
        assert!(truncated_entries);
        assert!(limited.len() <= 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn should_emit_fs_change_filters_noise_but_keeps_config() {
        assert!(should_emit_fs_change(CONFIG_FILE));
        assert!(should_emit_fs_change("spec.md"));
        assert!(should_emit_fs_change("sub/a.md.notes.json"));
        assert!(!should_emit_fs_change(""));
        assert!(!should_emit_fs_change(".git/HEAD"));
        assert!(!should_emit_fs_change("sub/.hidden/a.md"));
        assert!(!should_emit_fs_change("node_modules/pkg/README.md"));
        assert!(!should_emit_fs_change("target/debug/out.md"));
        assert!(!should_emit_fs_change("dist/index.md"));
        assert!(!should_emit_fs_change("a.md.notes.json.tmp"));
        assert!(!should_emit_fs_change("sub/~$report.docx"));
    }

    #[test]
    fn read_file_bounded_rejects_oversized_file() {
        let root = temp_dir("bounded");
        let p = root.join("big.bin");
        fs::write(&p, vec![0u8; 1024]).unwrap();
        assert_eq!(read_file_bounded(&p, 1024, "資料").unwrap().len(), 1024);
        let err = read_file_bounded(&p, 512, "資料").unwrap_err();
        assert!(err.contains("サイズが大きすぎます"));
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
        assert_eq!(remove_orphan_notes(&root, &canon, "gone.md", "X"), Err(NOTES_CONFLICT.to_string()));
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

    #[test]
    fn pdf_cache_file_accepts_only_known_names() {
        let base = Path::new("C:/cache");
        let key = "a".repeat(64);
        assert!(pdf_cache_file(base, &key, "text.json").is_ok());
        assert!(pdf_cache_file(base, &key, "p1.png").is_ok());
        assert!(pdf_cache_file(base, &key, "p123456.png").is_ok());
        for name in ["p0.png", "p01.png", "p.png", "p1234567.png", "p1.jpg", "../x", "p1.png/..", "text.json.tmp"] {
            assert!(pdf_cache_file(base, &key, name).is_err(), "{name}");
        }
        for bad in ["..".to_string(), "A".repeat(64), "a".repeat(63), format!("{}/", "a".repeat(63))] {
            assert!(pdf_cache_file(base, &bad, "text.json").is_err(), "{bad}");
        }
    }

    #[test]
    fn pdf_cache_round_trip_and_missing_is_empty() {
        let base = temp_dir("pdf-cache");
        let key = "b".repeat(64);
        assert!(pdf_cache_read(&base, &key, "p1.png", PDF_CACHE_LIMIT).unwrap().is_empty());
        pdf_cache_write(&base, &key, "p1.png", b"png", PDF_CACHE_LIMIT).unwrap();
        assert_eq!(pdf_cache_read(&base, &key, "p1.png", PDF_CACHE_LIMIT).unwrap(), b"png");
        // 一時ファイルは残らない
        let names: Vec<_> = fs::read_dir(base.join(&key)).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(names, ["p1.png"]);
        // 空・不正な名前は書かない
        assert!(pdf_cache_write(&base, &key, "p2.png", b"", PDF_CACHE_LIMIT).is_err());
        assert!(pdf_cache_write(&base, &key, "../evil", b"x", PDF_CACHE_LIMIT).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn pdf_cache_evicts_least_recently_opened_but_keeps_current() {
        let base = temp_dir("pdf-cache-evict");
        let (old, mid, new) = ("1".repeat(64), "2".repeat(64), "3".repeat(64));
        let set_used = |key: &str, secs: u64| {
            let f = fs::File::options().write(true).open(base.join(key).join("text.json")).unwrap();
            f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs)).unwrap();
        };
        // 1 つ 100 バイト × 2 ファイル
        for k in [&old, &mid] {
            pdf_cache_write(&base, k, "text.json", &[0; 100], u64::MAX).unwrap();
            pdf_cache_write(&base, k, "p1.png", &[0; 100], u64::MAX).unwrap();
        }
        set_used(&old, 1_000);
        set_used(&mid, 2_000);
        // mid を開き直す（読むと最後に開いた日時が今になる）→ old のほうが古い
        pdf_cache_read(&base, &mid, "text.json", u64::MAX).unwrap();
        pdf_cache_write(&base, &new, "p1.png", &[0; 100], u64::MAX).unwrap();
        // 上限 500 バイト: 合計 600 → old（200）を消して 400
        pdf_cache_write(&base, &new, "text.json", &[0; 100], 500).unwrap();
        assert!(!base.join(&old).exists());
        assert!(base.join(&mid).exists());
        assert!(base.join(&new).exists());
        // 上限 0 でも、いま開いた PDF は消さない
        pdf_cache_write(&base, &new, "text.json", &[0; 100], 0).unwrap();
        assert!(!base.join(&mid).exists());
        assert!(base.join(&new).join("p1.png").exists());
        // 開き直したとき（text.json を読んだとき）にも、上限を超えた分を消す
        pdf_cache_write(&base, &old, "text.json", &[0; 100], u64::MAX).unwrap();
        set_used(&old, 1_000);
        pdf_cache_read(&base, &new, "text.json", 250).unwrap();
        assert!(!base.join(&old).exists());
        assert!(base.join(&new).exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn decode_percent_decodes_utf8_and_rejects_broken() {
        assert_eq!(decode_percent("sub%2F%E5%9B%B31.png").unwrap(), "sub/図1.png");
        assert!(decode_percent("a%2").is_err());
        assert!(decode_percent("a%ZZ").is_err());
        assert!(decode_percent("%FF").is_err());
    }

    #[test]
    fn read_doc_asset_serves_only_images_inside_current_folder() {
        let dir_a = temp_dir("asset-a");
        let dir_b = temp_dir("asset-b");
        let canon_a = fs::canonicalize(&dir_a).unwrap();
        let canon_b = fs::canonicalize(&dir_b).unwrap();
        fs::write(dir_a.join("sub/pic.png"), b"PNG").unwrap();
        fs::write(dir_a.join("secret.md"), b"secret").unwrap();
        fs::write(dir_b.join("other.png"), b"OTHER").unwrap();

        // いま開いているフォルダ A の画像は読める
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/sub%2Fpic.png").unwrap(), (b"PNG".to_vec(), "image/png"));
        // 非画像ファイル・バックスラッシュ・フォルダ外参照は 403、存在しない画像は 404
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/secret.md").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/sub%5Cpic.png").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/..%2Fasset-b%2Fother.png").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/missing.png").unwrap_err().0, 404);
        // フォルダを B に切り替えると、A の画像は配信対象外になる
        assert_eq!(read_doc_asset(&dir_b, &canon_b, "/sub%2Fpic.png").unwrap_err().0, 404);
        assert_eq!(read_doc_asset(&dir_b, &canon_b, "/other.png").unwrap(), (b"OTHER".to_vec(), "image/png"));

        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
    }
}
