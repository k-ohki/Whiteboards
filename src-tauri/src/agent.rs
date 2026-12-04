//! AI エージェント用の MCP サーバ（Streamable HTTP、JSON 応答）。
//!
//! 127.0.0.1 の /mcp で JSON-RPC を受け、initialize と ping はここで答え、
//! tools/list と tools/call は webview（src/agent.ts）に中継して結果を返す。
//! 接続には Bearer トークンが必要。トークンとポートは設定フォルダの agent.json に書く。

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::{
    body::Bytes,
    extract::State as AxState,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, Mutex};

pub const DEFAULT_PORT: u16 = 47821;
const PROTOCOLS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

pub struct AgentBridge {
    app: AppHandle,
    pending: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
    ready: AtomicBool,
    client: std::sync::Mutex<String>,
    token: String,
    info: std::sync::Mutex<Option<Value>>,
}

pub fn config_file(dir: &Path) -> PathBuf {
    dir.join("agent.json")
}

fn random_token() -> String {
    let mut out = String::new();
    for i in 0..4u64 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        );
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// 前回のトークンを使い回す（Claude Code の設定に書いたトークンが変わらないように）
fn load_or_create_token(dir: &Path) -> String {
    if let Ok(text) = std::fs::read_to_string(config_file(dir)) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            if let Some(t) = v.get("token").and_then(|t| t.as_str()) {
                if t.len() >= 32 {
                    return t.to_string();
                }
            }
        }
    }
    random_token()
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_config_dir()?;
    std::fs::create_dir_all(&dir)?;
    let bridge = Arc::new(AgentBridge {
        app: app.handle().clone(),
        pending: Mutex::new(HashMap::new()),
        next: AtomicU64::new(1),
        ready: AtomicBool::new(false),
        client: std::sync::Mutex::new(String::new()),
        token: load_or_create_token(&dir),
        info: std::sync::Mutex::new(None),
    });
    app.manage(bridge.clone());
    tauri::async_runtime::spawn(async move {
        if let Err(e) = serve(bridge, dir).await {
            eprintln!("[agent] MCP サーバを起動できません: {e}");
        }
    });
    Ok(())
}

async fn serve(bridge: Arc<AgentBridge>, dir: PathBuf) -> std::io::Result<()> {
    let first = std::env::var("WHITEBOARD_MCP_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);
    let mut listener = None;
    for port in first..first.saturating_add(10) {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = listener.ok_or_else(|| std::io::Error::other("空いているポートがありません"))?;
    let port = listener.local_addr()?.port();
    let url = format!("http://127.0.0.1:{port}/mcp");
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
    let cfg = config_file(&dir);
    let doc = json!({ "port": port, "url": url, "token": bridge.token, "pid": std::process::id(), "exe": exe });
    std::fs::write(&cfg, serde_json::to_string_pretty(&doc).unwrap_or_default())?;
    restrict_permissions(&cfg);
    *bridge.info.lock().unwrap() = Some(json!({ "url": url, "token": bridge.token, "exe": exe, "config": cfg.display().to_string() }));
    eprintln!("[agent] MCP: {url}");

    let router = Router::new()
        .route("/mcp", post(mcp_post).get(not_allowed).delete(not_allowed))
        .with_state(bridge);
    axum::serve(listener, router).await
}

#[cfg(unix)]
fn restrict_permissions(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o600));
}
#[cfg(not(unix))]
fn restrict_permissions(_p: &Path) {}

async fn not_allowed() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, "this server answers POST only (no SSE stream)").into_response()
}

fn local_host(h: &str) -> bool {
    let host = if h.starts_with('[') { h.split(']').next().map(|s| &s[1..]).unwrap_or("") } else { h.split(':').next().unwrap_or("") };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

async fn mcp_post(AxState(b): AxState<Arc<AgentBridge>>, headers: HeaderMap, body: Bytes) -> Response {
    // DNS リバインディング対策: Host と Origin は localhost だけ
    if let Some(h) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        if !local_host(h) {
            return (StatusCode::FORBIDDEN, "forbidden host").into_response();
        }
    }
    if let Some(o) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let host = o.split("://").nth(1).unwrap_or("");
        if o != "null" && !local_host(host) {
            return (StatusCode::FORBIDDEN, "forbidden origin").into_response();
        }
    }
    let expected = format!("Bearer {}", b.token);
    let authorized = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(|v| v == expected)
        .unwrap_or(false);
    if !authorized {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "unauthorized: Authorization: Bearer <token> が必要です" }))).into_response();
    }
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(rpc_error(Value::Null, -32700, &e.to_string()))).into_response(),
    };
    match msg {
        Value::Array(items) => {
            let mut out = Vec::new();
            for m in items {
                if let Some(r) = handle(&b, m).await {
                    out.push(r);
                }
            }
            if out.is_empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                Json(Value::Array(out)).into_response()
            }
        }
        m => match handle(&b, m).await {
            Some(r) => Json(r).into_response(),
            None => StatusCode::ACCEPTED.into_response(),
        },
    }
}

fn rpc_error(id: Value, code: i64, msg: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } })
}

async fn handle(b: &Arc<AgentBridge>, m: Value) -> Option<Value> {
    let id = m.get("id").cloned()?; // 通知とクライアントからの応答には返さない
    let method = m.get("method").and_then(|v| v.as_str())?.to_string();
    let params = m.get("params").cloned().unwrap_or_else(|| json!({}));
    let res: Result<Value, (i64, String)> = match method.as_str() {
        "initialize" => {
            if let Some(name) = params.pointer("/clientInfo/name").and_then(|v| v.as_str()) {
                *b.client.lock().unwrap() = name.to_string();
            }
            let asked = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
            let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOLS[0] };
            Ok(initialize_result(version))
        }
        "ping" => Ok(json!({})),
        "tools/list" | "tools/call" => b.forward(&method, params).await,
        _ => Err((-32601, format!("method not found: {method}"))),
    };
    Some(match res {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err((code, msg)) => rpc_error(id, code, &msg),
    })
}

pub fn initialize_result(version: &str) -> Value {
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "whiteboard-player", "version": env!("CARGO_PKG_VERSION") },
        "instructions": "ユーザーの Whiteboard Player に開いているホワイトボードを読み書きする。最初に guide を呼んで決まりを読み、get_context でユーザーが見ている場所と選択を確かめてから作業する。変更は claim → 読む → 変わる分だけ書く（ifVersion 付き）→ claim を {} にする、の順。"
    })
}

impl AgentBridge {
    async fn forward(&self, method: &str, params: Value) -> Result<Value, (i64, String)> {
        // 画面の読み込みが終わるまで少し待つ
        for _ in 0..100 {
            if self.ready.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if !self.ready.load(Ordering::SeqCst) {
            return Err((-32000, "Whiteboard Player の画面がまだ準備できていません".into()));
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        let client = self.client.lock().unwrap().clone();
        let payload = json!({ "id": id, "method": method, "params": params, "client": client });
        if let Err(e) = self.app.emit_to("main", "agent://request", payload) {
            self.pending.lock().await.remove(&id);
            return Err((-32000, format!("画面に届けられません: {e}")));
        }
        match tokio::time::timeout(Duration::from_secs(60), rx).await {
            Ok(Ok(v)) => match v.get("__error").and_then(|e| e.as_str()) {
                Some(e) => Err((-32000, e.to_string())),
                None => Ok(v),
            },
            _ => {
                self.pending.lock().await.remove(&id);
                Err((-32000, "画面からの応答がありません（タイムアウト）".into()))
            }
        }
    }
}

#[tauri::command]
pub async fn agent_reply(bridge: State<'_, Arc<AgentBridge>>, id: u64, result: Value) -> Result<(), String> {
    if let Some(tx) = bridge.pending.lock().await.remove(&id) {
        let _ = tx.send(result);
    }
    Ok(())
}

#[tauri::command]
pub fn agent_ready(bridge: State<'_, Arc<AgentBridge>>) {
    bridge.ready.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn agent_info(bridge: State<'_, Arc<AgentBridge>>) -> Result<Value, String> {
    // サーバの起動を少し待つ
    for _ in 0..30 {
        if let Some(v) = bridge.info.lock().unwrap().clone() {
            return Ok(v);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("MCP サーバが起動していません".into())
}
