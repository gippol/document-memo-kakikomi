//! 資料内画像のカスタムプロトコル（`docasset`）。
//! いま開いている 1 フォルダ配下の画像拡張子だけを配信し、フォルダ切替時は旧フォルダを即座に遮断する。

use crate::paths::{resolve_existing, FolderState};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder};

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
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or("不正な URL エンコードです")?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or("不正な URL エンコードです")?;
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

fn error_response(status: u16, msg: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

pub(crate) fn handle_request<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    if request.method() != tauri::http::Method::GET {
        responder.respond(error_response(405, "method not allowed"));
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
        responder.respond(error_response(403, "folder not open"));
        return;
    };
    let uri_path = request.uri().path().to_string();
    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking(move || read_doc_asset(&root_path, &canon, &uri_path)).await;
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
            Ok(Err((status, msg))) => error_response(status, msg),
            Err(_) => error_response(500, "internal error"),
        };
        responder.respond(resp);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::temp_dir;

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
        assert_eq!(
            read_doc_asset(&dir_a, &canon_a, "/sub%2Fpic.png").unwrap(),
            (b"PNG".to_vec(), "image/png")
        );
        // 非画像ファイル・バックスラッシュ・フォルダ外参照は 403、存在しない画像は 404
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/secret.md").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/sub%5Cpic.png").unwrap_err().0, 403);
        assert_eq!(
            read_doc_asset(&dir_a, &canon_a, "/..%2Fasset-b%2Fother.png")
                .unwrap_err()
                .0,
            403
        );
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/").unwrap_err().0, 403);
        assert_eq!(read_doc_asset(&dir_a, &canon_a, "/missing.png").unwrap_err().0, 404);
        // フォルダを B に切り替えると、A の画像は配信対象外になる
        assert_eq!(read_doc_asset(&dir_b, &canon_b, "/sub%2Fpic.png").unwrap_err().0, 404);
        assert_eq!(
            read_doc_asset(&dir_b, &canon_b, "/other.png").unwrap(),
            (b"OTHER".to_vec(), "image/png")
        );

        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
    }
}
