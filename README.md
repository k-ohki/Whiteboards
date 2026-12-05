# Whiteboard Player

**ブラウザ版（GitHub Pages）: https://k-ohki.github.io/Whiteboards/** ・ [サンプルを開く](https://k-ohki.github.io/Whiteboards/?sample)

ブラウザ版は、再生と編集に使えます。保存はダウンロードになり、AI エージェントの接続（MCP）はデスクトップ版だけで使えます。

Claude の Whiteboard を書き出したファイルを、元に近い見た目で再生し、編集・保存できる Tauri アプリです。Whiteboard と同じ仕組み（ドキュメントのストア・claim・context）で、AI エージェントが MCP 経由でボードを操作することもできます。

## なぜ自作か

Claude の Whiteboard はファイルではなく、アーティファクトのデータベースに `board/meta` と `elements/<id>` の JSON として保存される独自形式です。これをそのまま読める OSS は見つかっていません（Excalidraw や tldraw は別形式で、埋め込み・表・`bends` 付きの矢印を再現できません）。

## 対応している要素

| 要素 | 再生 | 編集 |
|---|---|---|
| shape（13 種類の形、塗り、枠線、中抜き） | ✓ | 移動・リサイズ・文字・色・形・揃え |
| container（セクション） | ✓ | 動かすと中身も一緒に動く |
| text（`**太字**` `*斜体*` `` `code` `` リンク、リスト、wrap、placeholder） | ✓ | ✓ |
| arrow（直角の自動経路、`bends`、`fromSide`/`toSide`、ラベル、矢じり、破線、端点だけの矢印） | ✓ | 作成・端点のつなぎ替え・ラベル |
| stroke（ペン線） | ✓ | 描画・移動・拡大縮小 |
| image（画像、`crop`、Claude の SVG 描画、`_blob/` の画像） | ✓ | 挿入（貼り付け・ドロップ）・リサイズ |
| image.sketch（画面スケッチ。手描き風、Tailwind のよく使うクラス） | ✓ | 移動・幅 |
| html 埋め込み（`appifactEmbed` の load/save/onLoad/read/onRead/change/show） | ✓ 実際に動く | 状態はファイルに保存 |
| table（ヘッダ、`fills`、`heat`） | ✓ | セルの編集、行・列の追加と削除 |
| link カード、note、sticker、投票（face ステッカー） | ✓ | 移動 |
| ページ（`board/pages`） | ✓ | 追加・名前変更・削除 |

保存すると、読めなかった項目（comments など）もそのまま残ります。

## 使いやすさの機能

- **表示**：右下のズーム操作部（−・倍率メニュー・＋）とミニマップ。倍率は 5〜800% で、なめらかに動きます。トラックパッドのピンチ、タッチの 2 本指操作（パン・ピンチ）にも対応しています。表示位置はファイルとページごとに覚えています。
- **配置**：スマートガイド（端・中心・等間隔に吸着）とグリッド（表示・吸着）。Ctrl を押しながら動かすと吸着しません。複数選択したときは、整列と等間隔配置、まとめての拡大縮小・回転ができます。Alt+ドラッグで複製します。
- **回転**：右上の持ち手で回します（Shift で 15° ずつ）。回転したままでもサイズを変えられます。
- **作図**：カーソルを乗せると接続点が出て、ドラッグで矢印を引けます。何もない所で離すと、同じ形のブロックができます。選択したブロックの「＋」や Ctrl+矢印キーで、隣にブロックを追加できます。ほかに、書式のコピー（Ctrl+Alt+C / V）、右クリックメニュー、編集中の Ctrl+B / I、消しゴム（E）、レーザーポインタ（L）があります。
- **探す・書き出す**：検索（Ctrl+F）、要素一覧パネル（Ctrl+Shift+O）。PNG / SVG / PDF への書き出しは、選択中なら選択範囲、なければページ全体が対象です。動く埋め込みは画像に写りません。
- **守る**：未保存の変更を 20 秒ごとに退避し、次に起動したときに復元できます。最近使ったファイルの一覧も出ます（デスクトップ版）。
- **発表**：F5 で、セクションを 1 枚ずつ全画面で見せます（← → / Space、L でレーザー、Esc で終了）。
- `?` でショートカット一覧を表示します。

回転（`rotation`）は、このアプリが Claude Whiteboard の形式に足した項目です。Claude 側では無視されます。

## 操作

- **再生モード（▶）**：埋め込みを操作でき、クリックでリンクが開きます。Esc で編集に戻ります。
- 編集モードでは、埋め込みをダブルクリックするとその埋め込みだけ操作できます。
- 選択 `V`／移動 `H`（または Space を押しながらドラッグ）／付箋 `N`／ブロック `R`／楕円 `O`／ひし形 `D`／テキスト `T`／セクション `F`／矢印 `A`／ペン `P`
- ダブルクリックで文字を編集（何もない所ならテキストを追加）、Enter で選択中の要素を編集
- `Ctrl+Z` 元に戻す、`Ctrl+Shift+Z`／`Ctrl+Y` やり直す、`Ctrl+C`／`X`／`V`、`Ctrl+D` 複製、`Ctrl+G` グループ化（`Ctrl+Shift+G` で解除）
- `]` 最前面、`[` 最背面、矢印キーで少しずつ移動（Shift で 10 ずつ）、Alt+クリックでグループ内の 1 つだけ選択
- ホイールでスクロール、`Ctrl`+ホイール（ピンチ）でズーム、`Shift+1` で全体を表示
- `Ctrl+S` 保存、`Ctrl+O` 開く。JSON や画像はウィンドウにドロップしても開けます。

## AI エージェントから操作する（MCP）

Claude Whiteboard と同じ仕組みで、エージェントがボードを操作できます。

- **ストア**：ボードを `board/meta`・`board/pages`・`elements/<id>` のドキュメントとして読み書きします。パスも中身も Whiteboard と同じです。
- **バージョン**：ドキュメントごとに version があります。既にあるドキュメントへの書き込みには `ifVersion` が必要です。人が先に変えていた場合、書き込みは丸ごと拒否されます（conflict）。
- **claim**：エージェントが `board/claim-<id>` に作業範囲を書くと、画面に「〇〇が作業中…」の枠が出ます。`{}` を書くと消え、3 分間動きがなくても消えます。
- **context**：今のページ、表示範囲、選択中の要素（最後の 1 つが「これ」）、編集中の要素、人の変更回数（`edits`）を渡します。
- **guide**：要素の形式と書き込みの決まりを、エージェントに渡します（`src/agent-guide.ts`）。
- エージェントの 1 回の書き込みは、Ctrl+Z の 1 回で戻せます。変わった要素は一瞬光り、トースト通知が出ます。

### 接続

アプリを起動すると、`127.0.0.1:47821/mcp`（使われていれば 47830 まで順に試します）で MCP サーバが動きます。接続にはトークンが必要です。上部の **AI** ボタンを押すと、次の設定をコピーできます。

- **Claude Code**（HTTP）
  ```sh
  claude mcp add --transport http whiteboard http://127.0.0.1:47821/mcp --header "Authorization: Bearer <トークン>"
  ```
- **Claude Desktop など**（stdio）：アプリ本体を `--mcp-stdio` 付きで呼びます。アプリが起動していなければ自動で起動します。
  ```json
  { "mcpServers": { "whiteboard": { "command": "<アプリの実行ファイル>", "args": ["--mcp-stdio"] } } }
  ```
- トークンとポートは、設定フォルダの `agent.json`（`~/.config/local.whiteboard-player/` など）に書かれます。トークンは再起動しても変わりません。ポートを変えるときは、環境変数 `WHITEBOARD_MCP_PORT` を使います。

AI パネルでは、接続の許可・不許可、読み取り専用への切り替え、最近の操作の確認ができます。

### ツール

| ツール | 内容 |
|---|---|
| `guide` | 要素の形式・決まり・レイアウトの考え方 |
| `get_context` | ボードの情報、ユーザーのページ・表示範囲・選択・編集中の要素、claim 用の id |
| `db_get` / `db_list` | ドキュメントを読む（`db_list` は重なり順、`where` と `orderBy` を使える） |
| `db_write` | set / update（深いマージ、値 `null` でフィールドを消す）/ delete をまとめて実行。全部成功するか、何もしない |
| `db_str_replace` | 長い html / sketch / SVG の一部だけを置き換える |
| `get_layout` | 描画後の実寸、矢印の経路、問題点（文字のはみ出し・重なり・切れた矢印） |
| `read_asset` / `upload_asset` | 画像を読む・追加する |
| `show` | ユーザーの画面を指定した要素へ動かす（選択も可） |
| `save_board` / `open_board` | 保存、開く・新規作成（未保存の変更があるときは拒否） |

### 安全

- 受け付けるのは 127.0.0.1 からの接続だけです。トークンが必須で、Host と Origin も確認します（DNS リバインディング対策）。
- 埋め込み（html）は、これまでどおりネットワークなしの sandbox で動きます。

## ビルド

前提: Rust、pnpm、sccache、[Tauri v2 の前提ライブラリ](https://v2.tauri.app/start/prerequisites/)

`target-dir` を全アプリで共有するため、ユーザー全体の `~/.cargo/config.toml` に一度だけ書いておきます（このリポジトリの `.cargo/config.toml` は sccache の指定だけです）。

```toml
# ~/.cargo/config.toml
[build]
rustc-wrapper = "sccache"
target-dir = "/Users/<you>/.cache/cargo-target"   # 絶対パスで
```

```sh
pnpm install
pnpm app:dev     # 開発実行
pnpm app:build   # 配布用ビルド（target-dir/release/bundle に出力）
```

ブラウザだけで試す場合は `pnpm dev` で http://localhost:1420/?sample を開きます。保存はダウンロードになります。

DuckDB は使っていません。

## Claude のホワイトボードを書き出す

Claude に、次のように頼みます（ボードのリンクを付けます）。

> このホワイトボードを claude-whiteboard 形式の JSON で書き出して: https://claude.ai/artifact/…

Claude は次のものを読み出して 1 つの JSON にまとめ、ファイルで返します。

- `board/meta`、`board/pages`、`elements/*`（`db_get` と `db_list`）
- `_blob/<id>` の画像（`read_asset` で読み、data URI にして `assets` に入れる）

### ファイル形式（claude-whiteboard v1）

```jsonc
{
  "format": "claude-whiteboard",
  "version": 1,
  "source": "https://claude.ai/artifact/…",          // 任意
  "docs": {
    "board/meta":  { "v": 1, "title": "…", "order": ["e1", "e2"] },
    "board/pages": { "pages": { "p1": { "name": "…", "at": 1 } } },
    "elements/e1": { "type": "text", "x": 0, "y": 0, "text": "…" }
  },
  "assets": { "<blob id>": "data:image/png;base64,…" }
}
```

`docs` はデータベースのパスとドキュメントをそのまま写しています。そのため、Claude 側に書き戻すときも差分をそのまま `db_write` に使えます。`docs` だけのオブジェクトや、`[{path, data}]` の配列も読み込めます。

## Claude のホワイトボードに書き戻す

このアプリで編集して保存した JSON を Claude に渡し、次のように頼みます。

> この JSON の内容で、元のホワイトボードを更新して

ほかの人が編集していることもあるので、Claude はボード全体を作り直すのではなく、変わった要素だけを書き込みます。

## 制限

- ライブカーソル、コメント、タイマーなどの共同編集機能はありません（コメントはファイルに残ります）。
- 画面スケッチの Tailwind は、よく使うクラスだけに対応しています。スケッチ内の部品を指す矢印（`toSide: "Email"` など）は、スケッチの枠の辺につながります。
- 描画（`by: "claude"` の画像）の上に人が描き足した部分（paint）は表示しません。
- 色の正確な値は Whiteboard 本体の描画コードが公開されていないため、近い値を当てています（`src/theme.ts` で変更できます）。
