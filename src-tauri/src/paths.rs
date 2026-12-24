//! パス検証・フォルダ状態・サイズ上限付き読み込み・ディレクトリ走査・監視フィルタ。

use notify::RecommendedWatcher;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(crate) const NOTES_SUFFIX: &str = ".notes.json";
pub(crate) const CONFIG_FILE: &str = ".document-memo-kakikomi.json";
const SUPPORTED_EXT: &[&str] = &["md", "markdown", "docx", "pptx", "xlsx", "xlsm", "xls", "pdf"];
const SKIP_DIRS: &[&str] = &["node_modules", "target", "dist"];
/// ディレクトリ走査の深さ上限・エントリ数上限（スタックオーバーフローや巨大フォルダでの暴走を防ぐ）
const MAX_WALK_DEPTH: usize = 32;
const MAX_WALK_ENTRIES: usize = 50_000;
/// 1 ファイルあたりの読み込みサイズ上限（メモリ逼迫・WebView2 クラッシュを防ぐ）
pub(crate) const MAX_TEXT_DOC_SIZE: u64 = 20 * 1024 * 1024;
pub(crate) const MAX_BINARY_DOC_SIZE: u64 = 100 * 1024 * 1024;
pub(crate) const MAX_NOTES_FILE_SIZE: u64 = 16 * 1024 * 1024;

/// いま開いている資料フォルダ。各コマンドはここに登録された root に対してのみ動く。
pub(crate) struct OpenFolder {
    /// フロントエンドから渡された root（そのままの文字列。照合に使う）
    pub(crate) root: String,
    /// 正規化した絶対パス（シンボリックリンク等でフォルダ外に出ていないかの判定に使う）
    pub(crate) canon: PathBuf,
    pub(crate) _watcher: RecommendedWatcher,
}

#[derive(Default)]
pub(crate) struct FolderState(pub(crate) Arc<Mutex<Option<OpenFolder>>>);

/// 登録済みのフォルダと一致する root か確認し、(root のパス, 正規化したパス) を返す。
pub(crate) fn checked_root(state: &FolderState, root: &str) -> Result<(PathBuf, PathBuf), String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "内部エラー（状態をロックできません）".to_string())?;
    match guard.as_ref() {
        Some(f) if f.root == root => Ok((PathBuf::from(&f.root), f.canon.clone())),
        _ => Err(format!("開いていないフォルダへのアクセスです: {root}")),
    }
}

/// 相対パスをルート配下に解決する。`..` や絶対パスは拒否。
pub(crate) fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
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
pub(crate) fn resolve_existing(root: &Path, canon: &Path, rel: &str) -> Result<Option<PathBuf>, String> {
    let path = resolve(root, rel)?;
    if !path.exists() {
        return Ok(None);
    }
    ensure_inside(canon, &path)?;
    Ok(Some(path))
}

/// 書き込み用: 親フォルダがフォルダ内か確認する（ファイル自体はまだ無くてよい）。
pub(crate) fn resolve_for_write(root: &Path, canon: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = resolve(root, rel)?;
    let parent = path.parent().ok_or_else(|| format!("不正なパスです: {rel}"))?;
    ensure_inside(canon, parent)?;
    Ok(path)
}

pub(crate) fn notes_rel(rel: &str) -> String {
    format!("{rel}{NOTES_SUFFIX}")
}

pub(crate) fn to_rel(root: &Path, p: &Path) -> Option<String> {
    let rel = p.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    Some(parts.join("/"))
}

pub(crate) fn is_supported(p: &Path) -> bool {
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

pub(crate) fn read_file_bounded(path: &Path, limit: u64, label: &str) -> Result<Vec<u8>, String> {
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

pub(crate) fn read_string_bounded(path: &Path, limit: u64, label: &str) -> Result<String, String> {
    let bytes = read_file_bounded(path, limit, label)?;
    String::from_utf8(bytes).map_err(|e| format!("{label}を読めません: {e}"))
}

/// フォルダ内のファイルを反復的にたどる（隠しファイル・Word のロックファイル (~$xxx.docx)・SKIP_DIRS・
/// シンボリックリンク／ジャンクションは除外）。
/// スタックオーバーフローや巨大フォルダでの暴走を防ぐため、深さ・走査件数に上限を設ける。
/// 上限に達して一部を省略した場合は true を返す。
pub(crate) fn visit_files_bounded(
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

pub(crate) fn visit_files(dir: &Path, f: &mut impl FnMut(&Path, &str, u64)) -> bool {
    visit_files_bounded(dir, MAX_WALK_DEPTH, MAX_WALK_ENTRIES, f)
}

/// ファイル監視イベントをフロントエンドへ送るべきか。
/// フォルダ直下の設定ファイル（.document-memo-kakikomi.json）は通知対象とし、
/// それ以外の隠しファイル／隠しフォルダ（.git 等）・SKIP_DIRS（node_modules 等）・
/// 一時ファイル（*.tmp）・Office ロックファイル（~$*）は除外する。
pub(crate) fn should_emit_fs_change(rel: &str) -> bool {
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
pub(crate) fn doc_of_notes(path: &Path, name: &str) -> Option<PathBuf> {
    let doc = path.with_file_name(name.strip_suffix(NOTES_SUFFIX)?);
    is_supported(&doc).then_some(doc)
}

#[cfg(test)]
pub(crate) fn temp_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("document-memo-kakikomi-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(d.join("sub")).unwrap();
    d
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
