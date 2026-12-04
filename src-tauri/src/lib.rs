mod agent;
mod bridge;

use std::path::PathBuf;

pub use bridge::run_stdio_bridge;

/// 起動時の引数で渡されたファイル（コマンドラインから開く用）
#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && PathBuf::from(a).is_file())
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

/// 一時ファイルに書いてから置き換える（書き込み途中で壊れないように）
#[tauri::command]
fn write_text(path: String, contents: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let tmp = target.with_extension("json.tmp");
    std::fs::write(&tmp, contents.as_bytes()).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &target).map_err(|e| format!("{path}: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            agent::setup(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            initial_file,
            read_text,
            write_text,
            agent::agent_reply,
            agent::agent_ready,
            agent::agent_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
