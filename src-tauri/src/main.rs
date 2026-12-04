// Windows のリリースビルドでコンソールを出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // MCP クライアントから stdio で呼ばれたときは、ウィンドウを出さずに中継だけする
    if std::env::args().any(|a| a == "--mcp-stdio") {
        whiteboard_player_lib::run_stdio_bridge();
        return;
    }
    whiteboard_player_lib::run()
}
