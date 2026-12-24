//! 資料メモ かきこみ — バックエンド
//!
//! 非破壊の原則: 資料ファイルは読み取りのみ。書き込みは `<資料名>.notes.json` と、
//! 保存ダイアログで利用者が選んだ議事録・書き出しファイルに限定する。
//! （ほかに、アプリの設定フォルダの許可リストと、アプリのキャッシュフォルダの PDF の描画結果を書く）

mod doc_asset;
mod documents;
mod encoding;
mod export;
mod folder;
mod notes;
mod paths;
mod pdf_cache;

use paths::FolderState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(FolderState::default())
        .register_asynchronous_uri_scheme_protocol("docasset", doc_asset::handle_request)
        .invoke_handler(tauri::generate_handler![
            documents::list_documents,
            documents::list_all_notes,
            documents::read_document,
            documents::read_document_bytes,
            documents::read_config,
            documents::git_user_name,
            notes::read_notes,
            notes::write_notes,
            notes::write_notes_backup,
            notes::delete_orphan_notes,
            export::save_minutes,
            export::save_export,
            folder::pick_folder,
            folder::open_folder,
            folder::list_allowed_folders,
            folder::remove_allowed_folder,
            pdf_cache::pdf_cache_get,
            pdf_cache::pdf_cache_put
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
