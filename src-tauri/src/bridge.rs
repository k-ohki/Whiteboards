//! `whiteboard-player --mcp-stdio`
//!
//! stdio の MCP クライアント（Claude Desktop など）と、起動中のアプリの HTTP MCP サーバをつなぐ。
//! アプリが起動していなければ起動して待つ。1 行 1 メッセージの JSON-RPC。

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// tauri.conf.json の identifier と同じ
const IDENTIFIER: &str = "local.whiteboard-player";

fn config_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support").join(IDENTIFIER))
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(IDENTIFIER))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .map(|d| d.join(IDENTIFIER))
    }
}

struct Conn {
    url: String,
    token: String,
}

fn read_conn() -> Option<Conn> {
    let text = std::fs::read_to_string(config_dir()?.join("agent.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    Some(Conn { url: v.get("url")?.as_str()?.to_string(), token: v.get("token")?.as_str()?.to_string() })
}

enum Sent {
    Reply(String),
    Accepted,
}

fn post(conn: &Conn, body: &str, timeout: Duration) -> Result<Sent, String> {
    let res = ureq::post(&conn.url)
        .set("Authorization", &format!("Bearer {}", conn.token))
        .set("Content-Type", "application/json")
        .set("Accept", "application/json, text/event-stream")
        .timeout(timeout)
        .send_string(body);
    match res {
        Ok(r) if r.status() == 202 => Ok(Sent::Accepted),
        Ok(r) => r.into_string().map(Sent::Reply).map_err(|e| e.to_string()),
        Err(ureq::Error::Status(code, r)) => Err(format!("HTTP {code}: {}", r.into_string().unwrap_or_default())),
        Err(e) => Err(e.to_string()),
    }
}

fn alive(conn: &Conn) -> bool {
    matches!(post(conn, r#"{"jsonrpc":"2.0","id":"probe","method":"ping"}"#, Duration::from_secs(2)), Ok(Sent::Reply(_)))
}

/// 起動中のアプリにつなぐ。なければ起動して最大 20 秒待つ。
fn connect(launched: &mut bool) -> Option<Conn> {
    if let Some(c) = read_conn() {
        if alive(&c) {
            return Some(c);
        }
    }
    if !*launched {
        *launched = true;
        if let Ok(exe) = std::env::current_exe() {
            eprintln!("[whiteboard-mcp] アプリを起動します");
            let _ = std::process::Command::new(exe)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(400));
            if let Some(c) = read_conn() {
                if alive(&c) {
                    return Some(c);
                }
            }
        }
    }
    None
}

pub fn run_stdio_bridge() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut launched = false;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                write_line(&mut stdout, &json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":e.to_string()}}));
                continue;
            }
        };
        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();

        let reply = match connect(&mut launched) {
            Some(conn) => match post(&conn, &line, Duration::from_secs(75)) {
                Ok(Sent::Reply(body)) => serde_json::from_str::<Value>(&body).ok(),
                Ok(Sent::Accepted) => None,
                Err(e) => id.clone().map(|id| json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":format!("Whiteboard Player との通信に失敗: {e}")}})),
            },
            None => id.clone().map(|id| {
                // つながらなくてもクライアントの接続は保つ
                if method == "initialize" {
                    let v = msg.pointer("/params/protocolVersion").and_then(|v| v.as_str()).unwrap_or("2025-06-18");
                    json!({"jsonrpc":"2.0","id":id,"result":crate::agent::initialize_result(v)})
                } else if method == "ping" {
                    json!({"jsonrpc":"2.0","id":id,"result":{}})
                } else {
                    launched = false; // 次の要求でもう一度起動を試す
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"Whiteboard Player に接続できません。アプリを起動し、AI パネルで接続が許可されているか確認してください。"}})
                }
            }),
        };
        if let Some(r) = reply {
            write_line(&mut stdout, &r);
        }
    }
}

fn write_line(out: &mut std::io::Stdout, v: &Value) {
    let mut lock = out.lock();
    let _ = writeln!(lock, "{}", serde_json::to_string(v).unwrap_or_default());
    let _ = lock.flush();
}
