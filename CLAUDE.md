# CLAUDE.md — Whiteboard Player 引き継ぎメモ

Claude の Whiteboard（claude.ai のアーティファクトの一種）を、手元で再生・編集する Tauri v2 アプリ。
同じ仕組み（ドキュメントのストア・claim・context）で、AI エージェントが MCP 経由でボードを操作できる。
ブラウザ版は GitHub Pages で公開する: https://k-ohki.github.io/Whiteboards/

## 守るルール（オーナーの方針）

- 説明は簡潔に、要点を押さえる。
- フロントエンドは **pnpm**。npm / yarn は使わない。
- Rust のビルドは **sccache** を通す（`.cargo/config.toml` の `rustc-wrapper`）。`target-dir` は全アプリで共有し、ユーザー全体の `~/.cargo/config.toml` か `CARGO_TARGET_DIR` で設定する。リポジトリ内には書かない。
- このアプリは DuckDB を使わない。もし DuckDB を足すなら、ソースからビルドしない（bundled 禁止）。ビルド済みの libduckdb（`<OWNER>/libduckdb-prebuilt`、private、v2.0.1）を使い、`duckdb = "~1.20001.0"` に固定する。`DUCKDB_LIB_DIR` / `DUCKDB_INCLUDE_DIR` を設定し、libduckdb はアプリに同梱する。取得に失敗しても bundled に切り替えたりバージョンを変えたりせず、原因を報告して指示を待つ。
- Claude の Whiteboard 本体の描画コード（app.js）は公開されていない。見た目は Whiteboard の仕様から再現したもので、色は近い値を当てている（`src/theme.ts`）。

## コマンド

```sh
pnpm install
pnpm dev                 # ブラウザで http://localhost:1420/?sample
pnpm build               # tsc --noEmit + vite build → dist/
pnpm app:dev             # Tauri で開発実行
pnpm app:build           # 配布用ビルド
PAGES_BASE=/Whiteboards/ pnpm build   # Pages 用（CI が自動で設定）
```

- URL に `?sample` を付けるとサンプルボードを開く。`?debug` を付けると `window.__S`（アプリの状態）と `window.__agent`（エージェント API）が出る。
- Linux で Tauri をビルドするには `libwebkit2gtk-4.1-dev` などが要る。

## 構成

```
src/
  main.ts          エディタ本体（状態 S、ポインタ・キー操作、履歴、ツールバー、プロパティ、ページ、AI パネル、AgentHost の実装）
  model.ts         Board 型、ファイルの読み書き（parseBoard / serializeBoard）、snapshot / restore
  render.ts        Renderer: 要素ごとに DOM ノードを持ち、変わった所だけ作り直す。iframe は作り直さない（再読み込みで状態が消えるため）
  geometry.ts      図形の輪郭（13 種類）、矢印の経路（自動の直角経路・bends）、ペン線の平滑化
  sketch.ts        画面スケッチ（image.sketch）。Tailwind のよく使うクラスをその場で CSS にする。sandbox iframe と nonce 付き CSP
  embed.ts         html 埋め込み。appifactEmbed（load/save/onLoad/read/onRead/change/show）を postMessage で再現。ネットワークなしの CSP
  markdown.ts      text のインライン記法（**太字** *斜体* `code` [link](url)、行頭の - と 1.）
  theme.ts         名前付きの色と文字サイズ
  agent.ts         エージェント API（ドキュメントのストア、version、claim、context、MCP ツールの定義と処理）
  agent-guide.ts   guide ツールが返すエージェント向けガイド
  io.ts            Tauri とブラウザの入出力の切り替え
src-tauri/src/
  lib.rs           コマンド（initial_file / read_text / write_text）と setup
  agent.rs         MCP サーバ（axum、127.0.0.1:47821〜47830 の /mcp、Bearer トークン、JSON 応答のみ）。tools/* は webview に中継する
  bridge.rs        `--mcp-stdio` モード: stdio ⇄ HTTP の中継。アプリが起動していなければ起動する
  main.rs          `--mcp-stdio` で分岐
samples/sample.whiteboard.json   全要素を含むテスト用ボード（2 ページ）
.github/workflows/pages.yml      main への push で Pages にデプロイ
```

## データ形式

ファイル（claude-whiteboard v1）:
`{format: "claude-whiteboard", version: 1, source?, docs: {"board/meta", "board/pages", "elements/<id>", …}, assets: {<blob id>: dataURI}}`

- `docs` は Whiteboard のアーティファクトのデータベースをそのまま写したもの。読めない docs（comments など）も `otherDocs` に残して保存し直す。
- `board/meta.order` は重なり順（奥 → 手前）。order にない要素は、セクションを奥、それ以外を手前に足す。
- 画像は `src` が data URI か `_blob/<id>`。`_blob/<id>` の中身は `assets` から引く。ローカルで足した画像は `_blob/local-xxxx`。
- 互換のため、`docs` だけのオブジェクトや `[{path, data}]` の配列も読み込める。
- claude.ai との書き出し・書き戻しの手順は、スキル `whiteboard-file-sync` にまとめてある（db_get / db_list / read_asset で書き出し、差分だけ ifVersion 付きで db_write）。

## エージェント（MCP）の仕組み

- 流れ: MCP クライアント → Rust の `/mcp` → イベント `agent://request` → `Agent.handle`（agent.ts）→ `agent_reply` コマンド → Rust → クライアント。
- `initialize` と `ping` は Rust が答える。`tools/list` と `tools/call` は JS に中継する（ツールの定義は agent.ts の `TOOLS` だけ）。画面の準備ができるまで（`agent_ready`）最大 10 秒待つ。応答のタイムアウトは 60 秒。
- 設定ファイルは app_config_dir の `agent.json`（`{port, url, token, pid, exe}`、権限 0600）。トークンは再起動しても変えない。stdio ブリッジもこのファイルを読む。identifier `local.whiteboard-player` は bridge.rs の `IDENTIFIER` と揃える。
- version: 呼ばれるたびに `refresh()` がドキュメントを JSON にして前回と比べ、変わっていれば version を上げる。エージェント以外による変化は `edits` に数える。ボードが入れ替わったら全部リセットする。
- db_write: 既存ドキュメントには ifVersion が必須。全部成功するか、何もしない（失敗したら fullClone から戻し、履歴も外す）。update は深いマージで、値 `null` はフィールドを消す。成功すると Undo 1 回分になり、変わった要素が光ってトーストが出る。claim だけの書き込みは履歴に積まない。
- claim: `board/claim-<id>` は Board に入れず、`Agent.claims` に置く（ファイルに保存しない）。`{}` で終わり、3 分動きがなければ消える。
- 安全: 127.0.0.1 だけで受け、Host / Origin を確認し、Bearer トークンを必須にする。AI パネルで接続のオン・オフと読み取り専用を切り替えられる（localStorage の `wb.agent.enabled` と `wb.agent.readonly`）。
- ツールを足すときは `TOOLS`（スキーマ）、`Agent.call` の switch、`agent-guide.ts`、README のツール表を揃えて更新する。

## 実装上の注意

- Pointer capture のせいで、`dblclick` の `e.target` は viewport になる。要素は `document.elementFromPoint` で引き直す（main.ts の dblclick ハンドラ）。
- iframe（埋め込み・スケッチ）は DOM の中で動かすと再読み込みされる。render.ts の `placeFrame` / 並べ替えでは、必要なとき以外動かさない。要素の `sig` に `state` を含めないのも同じ理由。
- 編集操作は `commit(fn)`（履歴を積む → 変更 → 再描画）を通す。ドラッグは、最初に動いたときに一度だけ `pushHistory()` する。
- `[hidden]` は CSS で `display: none !important` にしている（display を指定した要素でも hidden が効くように）。
- Tauri の CSP は null。埋め込みとスケッチの iframe は、srcdoc の中の meta CSP でネットワークを止めている。
- テキスト要素の大きさは描画後に DOM から測る（`R.boxOf`）。矢印はその寸法を使って、最後に経路を描く。

## テストのしかた

- ブラウザで: `pnpm vite preview` を立て、Playwright で `?sample&debug` を開く。`__agent.handle('tools/call', {name, arguments}, 'test')` でエージェント API を試せる。
- 実アプリで: Xvfb の上でデバッグビルドを `<board.json>` を引数にして起動する。`agent.json` のトークンで `/mcp` に POST するか、`whiteboard-player --mcp-stdio` に 1 行 1 メッセージの JSON-RPC を流す。
- これまでに確かめたこと: 全要素の描画、移動・リサイズ・文字の編集・作成・矢印・Undo、埋め込みでの投票と、埋め込みによるボードの変更、MCP（HTTP と stdio）、ifVersion の衝突、claim の枠、Pages 用の base パス。

## 状態と残り

- GitHub Pages: ワークフローは用意済み。リポジトリの Settings → Pages で Source を **GitHub Actions** にする必要がある（このセッションからは変更できなかった）。初回のデプロイは build は成功し、deploy で失敗したので、有効にしてから再実行する。
- macOS / Windows でのビルドは未確認（確認したのは Linux だけ）。stdio ブリッジは、Windows の GUI サブシステムでもパイプが使える前提。
- 再現していないもの: スケッチ内の部品への矢印（スケッチの枠につながる）、描画の上に人が描き足した部分（paint）、ライブカーソル、コメント、タイマー。
- 案: Tauri のビルド・リリース用ワークフロー、エージェント向けのスクリーンショットツール、ファイルの関連付け（macOS は `RunEvent::Opened` の対応が要る）。
