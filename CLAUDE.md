# CLAUDE.md — Whiteboard Player 引き継ぎメモ

Claude の Whiteboard（claude.ai のアーティファクトの一種）を、手元で再生・編集する Tauri v2 アプリ。
同じ仕組み（ドキュメントのストア・claim・context）で、AI エージェントが MCP 経由でボードを操作できる。
ブラウザ版は GitHub Pages で公開する: https://k-ohki.github.io/Whiteboards/

## アーティファクトとして公開する（最短手順）

claude.ai のアーティファクトにするよう頼まれたら、これだけで済む（設計の説明は下の「アーティファクト版」）。

1. `pnpm artifact` を実行する。ビルドして、公開に使う引数を JSON で標準出力に出す（ビルドのログは標準エラー）。
   - `publish`: `publish_files` にそのまま渡す `{title, icon, files: [{as, path}]}`
   - `declare`: `declare_capabilities` に渡す `capabilities`
2. `list_artifacts` で同じ title のアーティファクトを探す。あれば `get_artifact` で version を取り、その slug・version で `publish_files`（`mode: "replace"`、title と icon は省く）。なければ slug なしで作る。
3. 新しく作ったとき、または `artifact.config.json` の capabilities を変えたときだけ、`declare_capabilities` を呼ぶ。

- 設定は `artifact.config.json`（題・アイコン・宣言する機能・出力先）。ここを変えれば手順はそのまま。
- ボードの中身はアーティファクトのデータベースにある。作り直しても消えず、新しいアーティファクトは空のボードで始まる。
- 特定のアーティファクトの URL や slug はリポジトリに書かない（公開先は使う人ごとに違う）。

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
pnpm build:artifact      # アーティファクト用 → dist-artifact/（base ./、index.html に #agent-guide を入れる）
pnpm artifact            # 上のビルド＋公開に使う引数（JSON）を出す
```

- URL に `?sample` を付けるとサンプルボードを開く。`?debug` を付けると `window.__S`（アプリの状態）と `window.__agent`（エージェント API）が出る。
- Linux で Tauri をビルドするには `libwebkit2gtk-4.1-dev` などが要る。

## 構成

```
src/
  main.ts          エディタ本体（状態 S、ポインタ・キー操作、履歴、ツールバー、プロパティ、ページ、AI パネル、AgentHost の実装、
                   ズーム・ミニマップ・表示の記憶、回転・グループ操作、接続点・クイック追加、メニュー、検索、要素一覧、書き出し、バックアップ、発表）
  snap.ts          スマートガイド（端・中心・等間隔）とグリッドへの吸着の計算
  export.ts        PNG / SVG / PDF の書き出し（html-to-image で #world を画像にする、PDF は jspdf）
  model.ts         Board 型、ファイルの読み書き（parseBoard / serializeBoard）、snapshot / restore
  render.ts        Renderer: 要素ごとに DOM ノードを持ち、変わった所だけ作り直す。iframe は作り直さない（再読み込みで状態が消えるため）
  geometry.ts      図形の輪郭（13 種類）、矢印の経路（自動の直角経路・bends）、ペン線の平滑化
  sketch.ts        画面スケッチ（image.sketch）。Tailwind のよく使うクラスをその場で CSS にする。
                   iframe は sandbox="allow-same-origin"（スクリプトなし）＋ script-src 'none'。親が高さを測れ、書き出しにも写る
  embed.ts         html 埋め込み。appifactEmbed（load/save/onLoad/read/onRead/change/show）を postMessage で再現。ネットワークなしの CSP
  markdown.ts      text のインライン記法（**太字** *斜体* `code` [link](url)、行頭の - と 1.）
  theme.ts         名前付きの色と文字サイズ
  agent.ts         エージェント API（ドキュメントのストア、version、claim、context、MCP ツールの定義と処理）
  agent-guide.ts   guide ツールが返すエージェント向けガイド
  io.ts            Tauri・ブラウザ・アーティファクトの入出力の切り替え（isArtifact、cap()、ページ内ダイアログ、downloads）
  artifact.ts      アーティファクト版: ボードとアーティファクトのデータベースの双方向同期（ArtifactSync）
  ai-chat.ts       アーティファクト版: AI パネルのチャット（sample に agent.ts のツールを渡す）
  diagrams/        自動レイアウト図（今はマインドマップ）
    index.ts       登録（KINDS）、ボードから木を組む、署名を比べて変わった図だけ配置し直す（relayoutAll）、
                   ノードの追加・並べ替え・付け替え（dropNode）、取り込み（normalize）、Markdown 化
    types.ts       DiagramKind（size / layout / nodeStyle）と、データの持ち方の説明
    mindmap.ts     ツリー配置（右・左・両側、曲線 / 直角の枝）と放射配置（物理）
    fta.ts         故障の木: 上から下の配置、ゲートの SVG、確率 Q、最小カットセット、アウトラインの [AND] [p=…] の読み書き
    force.ts       d3-force の設定（乱数の種固定・回数固定）と、矩形どうしの衝突の力
    measure.ts     canvas で文字を測り、ノードの大きさを決める（DOM の描画を待たない）
    outline.ts     字下げした箇条書き ⇔ 木
src-tauri/src/
  lib.rs           コマンド（initial_file / read_text / write_text）と setup
  agent.rs         MCP サーバ（axum、127.0.0.1:47821〜47830 の /mcp、Bearer トークン、JSON 応答のみ）。tools/* は webview に中継する
  bridge.rs        `--mcp-stdio` モード: stdio ⇄ HTTP の中継。アプリが起動していなければ起動する
  main.rs          `--mcp-stdio` で分岐
samples/sample.whiteboard.json   全要素を含むテスト用ボード（2 ページ）
artifact.config.json             アーティファクトとして公開するときの題・アイコン・宣言する機能・出力先
scripts/artifact.mjs             dist-artifact/ から publish_files / declare_capabilities の引数を作る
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

## アーティファクト版

- 判定: `window.claude.use` があれば `io.isArtifact`。`main.ts` の `startArtifact()` が `db` / `assets` / `user` を取り、`ArtifactSync` を始める。`db` が null なら保存できないことを知らせて普通に動く。
- 読む: `board` と `elements` のコレクションを購読。最初の確定スナップショット（fromCache でない）で `parseBoard` → `loadBoard`。以降は変わったドキュメントだけをその場で当てる（iframe を作り直さない）。ドラッグ中・編集中は待つ。当てる前に `pushHistory()` するので Ctrl+Z で戻せる。`board/claim-*` は `agent.externalClaim` へ。
- 書く: `markDirty()` が `sync.schedule()` を呼ぶ。`boardDocs(board)` と cache（db にあると分かっている中身、キー順に依らない `canon`）の差分だけを set / delete。要素 → pages → meta の順、4 件ずつ。自分の書き込みの戻りは cache と同じなので無視される。
- 衝突はページ側では後勝ち（SDK に ifVersion がない）。チャットの Claude の `db_write` はサーバ側で ifVersion を確かめる。
- 画像: `_blob/local-*`（data URI）は書く前に `assets.upload` し、src を `_blob/<id>` に変える。手元にない `_blob/<id>` は `/_blob/<id>` で読む（`model.ts` の `setBlobServed`）。JSON 書き出しでは `inlineServedAssets` で data URI に戻す。
- アーティファクトでは confirm / window.open / `<a download>` が使えない。`io.askYesNo` はページ内ダイアログ、`openUrl` は a 要素のクリック、保存は `downloads.save`。
- AI パネルのチャット: `sample(input, {tools})`。tools は `PAGE_TOOLS`（agent.ts の TOOLS の一部）で、execute は `agent.handle("tools/call", …)`。ラウンド数が少ないので、最後の user ターンに get_context と db_list の結果を入れる。ツール結果は 30KB で切る。
- 確かめ方: artifact-emulator で `--caps db,user,assets,sample,downloads`。2 つのページを開き、片方から `claude.use('db')` で書くともう片方に出ることを確かめた。

## 自動レイアウト図

- データ: ルートに `diagram: {kind, v, dir, edge, mode, auto}`、ノードに `dg: {d: ルート, p: 親, o: 順, side?, pin?}`、枝（生成要素）に `dg: {d, gen: "edge", c: 子}`。
  どれも普通の要素で、Claude の Whiteboard では無視される拡張項目（rotation と同じ扱い）。
- `renderAll()` の先頭で `DG.relayoutAll()` を呼ぶ（ドラッグ中・文字の編集中は呼ばない）。図ごとの署名（要素の JSON）が前回と同じなら何もしない。
  `commit` の中の変更は、続く renderAll で配置され、同じ Undo 1 回分になる。エージェントの db_write は、version を確定する前に `host.relayout()` を呼ぶ（配置の変更を人の edits に数えないため）。
- 配置は決定的にする（同じ入力 → 同じ出力）。Undo で戻した状態を配置し直しても変化しない。物理（放射）も、ツリー配置を初期位置にし、乱数の種と回数を固定している。
  ドラッグ中のプレビュー（`liveRelax`）だけは今の位置から緩めるので、離したときに少し動く。
- 枝は子ごとに 1 つ。同じ子・同じ type の枝は id を使い回す。消した直後に同じ id で別の type を作ることがあるので、render.ts は種類が変わった id の DOM を作り直す。
- 直角の枝は `bends: ["h", n]` で、親子の高さが近くても直角に折る（bends なしで向かい合う 2 辺が 44px 未満だと斜めの直線になるため）。
- 故障の木（fta）: ノードに `fta: {gate, k, t, p, r}`。ゲート（image、key `g:<id>`）・線（2 点のペン線。3 点以上は平滑化されるため）・確率の表示（text、`p:` / `q:`）は生成要素。
  生成要素のキーは `<種類>:<ノード id>` か子の id（`DG.ownerOf` で持ち主を引く。ゲートを選ぶとその事象のプロパティを出す）。
  役割（top / event / basic / undev）が変わったときだけ、`LayoutResult.patch` で形と色を変える（`fta.r` に今の役割）。人が変えた色は残る。
  故障の木のノードには「＋」（クイック追加）を出さない（下のゲートと重なるため）。
  向きは `diagram.dir`: "down"（上→下、既定）か "right"（左→右。ゲートの SVG を回し、確率の表示は箱の下）。主軸・交差軸で書いてあるので、両方同じコード。
  配置: 主軸は深さごとにそろえ、交差軸は部分木の占める矩形どうしを主軸で重なる所だけ離して詰める（輪郭で詰める。浅い部分木は深い隣の空きに寄る）。
  基本事象は角丸四角（楕円は文字の横に無駄な幅が出るため）。形は役割で決まり、違っていれば直す。
- 図の種類を足すときは: `DiagramKind` を実装して `KINDS` に登録、agent.ts の `diagram_create` の enum、agent-guide.ts、README を揃える。
  フロー図・電気図面のようなグラフは ELK（elkjs、動的 import）を使う予定。

## 実装上の注意

- 回転は要素の `rotation`（度）。このアプリの拡張なので、Claude 側では無視される。`R.rawBox` が回転前の箱、`R.boxOf` が回転後の外接箱（矢印の経路・選択範囲・吸着に使う）。回転した要素のリサイズは、ローカル座標で計算し、反対側の角が動かないようにずらす（`doResize`）。
- 場所のない投票ステッカー（`face: true`、x なし）に x を付けてはいけない（付けると画面の隅に出てしまう）。要素を動かす処理は `typeof el.x === "number"` で確かめる。
- 選択中の 1 要素には、接続点を出さない（リサイズの持ち手と重なるため）。
- `#viewport` は user-select: none。編集欄・検索欄・一覧だけ選択できる。
- 端末側に保存するもの（localStorage）: `wb.views`（表示位置。キーはファイルパスか `untitled:<題名>` ＋ページ）、`wb.settings`（グリッド・ガイド・ミニマップ）、`wb.recent`（最近使ったファイル）。バックアップはデスクトップ版が app_data_dir の `backup.json`、ブラウザ版は IndexedDB。
- 書き出しで読み込みに失敗する要素があると、html-to-image は Event で失敗する。スケッチ内の img などは中身のない箱に置き換えてあり、失敗したらスケッチを外してもう一度試す。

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
  使いやすさの機能（ズーム・ミニマップ・表示の記憶・ピンチ、回転と回転後のリサイズ、吸着・等間隔、Alt 複製、整列、グループの拡大縮小、接続点・クイック追加、書式コピー、右クリック、消しゴム、レーザー、検索、一覧、PNG/SVG/PDF、ヘルプ、発表、バックアップの復元）。
- Playwright でドラッグを試すときは、前の操作で表示が動いていないか注意する（クイック追加は新しいブロックへ画面を動かす）。

## 状態と残り

- GitHub Pages: 有効（Source は GitHub Actions）。main に push すると自動でデプロイされる。公開先は https://k-ohki.github.io/Whiteboards/
- macOS / Windows でのビルドは未確認（確認したのは Linux だけ）。stdio ブリッジは、Windows の GUI サブシステムでもパイプが使える前提。
- 再現していないもの: スケッチ内の部品への矢印（スケッチの枠につながる）、描画の上に人が描き足した部分（paint）、ライブカーソル、コメント、タイマー。
- 案: Tauri のビルド・リリース用ワークフロー、エージェント向けのスクリーンショットツール、ファイルの関連付け（macOS は `RunEvent::Opened` の対応が要る）。
