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

/// 書き出し（PNG / PDF）用: base64 をデコードして保存する
#[tauri::command]
fn write_base64(path: String, data: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| format!("{path}: {e}"))
}

fn backup_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("backup.json"))
}

/// 未保存の変更の退避（異常終了したときの復元用）
#[tauri::command]
fn backup_write(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    let p = backup_path(&app)?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[tauri::command]
fn backup_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let p = backup_path(&app)?;
    Ok(std::fs::read_to_string(p).ok())
}

#[tauri::command]
fn backup_clear(app: tauri::AppHandle) -> Result<(), String> {
    let p = backup_path(&app)?;
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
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
            write_base64,
            backup_write,
            backup_read,
            backup_clear,
            agent::agent_reply,
            agent::agent_ready,
            agent::agent_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
