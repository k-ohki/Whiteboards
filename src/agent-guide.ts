// エージェントに渡すガイド（guide ツールの返り値）

export const GUIDE = String.raw`# Whiteboard Player — エージェント向けガイド

ユーザーの手元の Whiteboard Player に開いているボードを、ドキュメントのストアとして読み書きする。
ユーザーは同じボードを見ながら編集しているので、あなたは「チームの一員」として振る舞う。

## ストア

- board/meta: {v: 1, title, order: [id…]}。order は重なり順（奥 → 手前）。
- board/pages: {pages: {<id>: {name, at, gone?}}}。at の順に並ぶ。
- elements/<id>: 要素 1 つ（id は含めない）。page を省くと p1。
- board/claim-<claim>: 作業中の枠（下記）。
- comments/<id> など: 触らない。

読む: db_get / db_list（elements は重なり順）。書く: db_write（ops は全部成功するか何もしない）。
- op は set（作成・置き換え）/ update（深いマージ、値 null でフィールドを消す）/ delete。
- 既にあるドキュメントへの op には ifVersion（最後に読んだか書いたときの version）が必須。
  人が先に変えていたら conflict で全体が拒否されるので、読み直してやり直す。
- 1 回の db_write はユーザーの Undo 1 回分。意味のまとまりごとに書く。
- 長い文字列（html, sketch, SVG の src）の一部だけ直すときは db_str_replace。

## 手順

1. get_context。page（ユーザーが見ているページ）、viewport、selected（最後が「これ」）、editing、claim を得る。
   短い依頼は、選択中・表示中のものについての依頼として受け取る。
2. 変更するなら、最初に claim を書く（その 1 件だけの db_write）:
   {op: "set", path: "board/claim-<claim>", data: {x, y, w, h, page}} か {ids: [...]}。
   ユーザーの画面に「作業中」の枠が出る。読む前に、空いている場所の見当で書いてよい。
3. ボード全体を読む（db_get board/meta、db_list elements limit 1000）。
   edits が前回より増えていたら、人が変更しているので読み直す。
4. 変わるものだけを書く。ボードを作り直さない。人が置いた物の位置・言葉・色・グループは、依頼に関係しない限り変えない。
5. 最後の db_write の最後の op で claim を {} にする（ifVersion 付き）。
6. 必要なら get_layout で実寸と issues（はみ出し・重なり・切れた矢印）を確かめて直す。show でユーザーの画面を変更箇所へ移せる。
7. 返事は 2〜3 文で、何をどこに置いたか、何を仮定したか。

## id と重なり順

- 新しい id は e<数字>。ボード上で一番大きい e 番号の次から振る（e9 の次は e10）。単語は使わない。
- 新しい要素は自動で一番手前に入る（セクションはほかのセクションの手前、それ以外の要素の奥）。
  何かの下に置きたい・重ねたいときだけ board/meta の order を全 id で書き直す。
- 要素を消すときは、つながっている矢印も消す。
- 新しい要素は context の page に置く（p1 以外なら "page": "<id>" を書く）。

## レイアウト

- 新しいボードは 1,500 × 750 くらいに収める。1 つ置いて、次をそこからの計算で置く（列と行をそろえる）。
- 間隔: 隣同士 24、矢印でつなぐ箱同士 64、矢印にラベルがあるなら 144。矢印でつなぐ箱は中心をそろえる。
- タイトル（text, size title）とその下に要点（text, body, wrap）を置くと、外から来た人にも分かる。
- 大きさで重要さ、間隔で話題の切れ目、箱で「1 つの物」を表す。色の意味は 4 種類までで、ボード全体で同じ意味に使う。
- セクションの中身は枠の内側に 24 空ける。セクションの題は枠の 28 上に 1 行で出るので、見出しから 52 以上下げて置く。

## 要素

色: ブロック・セクション = yellow | peach | pink | green | blue | purple | white（灰色）。省略すると green。
文字・ペン・矢印・枠線 = ink | terracotta | blue | green | purple。どちらにも #rrggbb を使える。
文字サイズ size: small 14 | body 16 | large 28 | title 48 | huge 96（px）。

- shape（ブロック）: {type, kind, x, y, w, h, color, text, size, textAlign, stroke, hollow}
  kind: rect | rounded | ellipse | diamond | pill | hexagon | parallelogram | database | queue | document | cloud | person
  文字が入りきる大きさにする（1 文字 ≒ size の 0.5〜1 倍の幅、1 行 ≒ size の 1.5 倍の高さ。和文は 1 文字 ≒ size）。
- container（セクション）: {type, x, y, w, h, text, color}。中身より先（奥）に置く。
- text: {type, x, y, text, size, color, wrap, textAlign, placeholder}。w/h はない。wrap（折り返し幅）を省くと 1 行。
  行頭 "- " "1. " はリスト。**太字** *斜体* ***両方*** ` + "`code`" + ` [label](https://…) が使える。
- arrow: {type, from, to, fromSide, toSide, label, head, heads, dash, color, bends}
  from/to は要素 id か [x, y]。side: top | right | bottom | left。head: end | both | none。
  heads: [from側, to側]（none | arrow | circle）は head より優先。
  bends: ["v"|"h", n1, n2, …] で経路を指定。最初の脚の向き、続いて中間の脚の位置。
  前半（3 つなら 2 つ）は from の中心から、残りは to の中心から測る。箱を横切る経路はこれで避ける。
  矢印をペン線・ステッカー・埋め込み・矢印につながない。
- stroke（ペン線）: {type, x, y, points: [x0, y0, x1, y1, …]（x,y からの相対）, color, width}。3 点以上は滑らかになる。
- image: {type, x, y, w, h, src, crop, href}。src は upload_asset の url（_blob/<id>）か data:image/… URI（100KB まで）。
  あなたの描画は {by: "claude", style, src: "data:image/svg+xml,<svg …>…</svg>"}。SVG は 1 行、属性は ' で囲み、# は %23、% は %25、& は &amp;。SVG の中に <text> を入れない（言葉は横に text で置く）。
- 画面スケッチ: {type: "image", x, y, w, by: "claude", sketch: "<main title=\"…\">…</main>", style}。h は書かない（中身で決まる）。
  Tailwind の flex / grid / gap / p / m / w / h / border / rounded / bg-* / text-* が使える。p は波線、img は × の箱になる。
- html（埋め込み）: {type, x, y, w, h, html, state, board}。ネットワークなし。上 26 は題のタブ（<title> が出る）。
  保存: var data = Object.assign({…}, appifactEmbed.load()); … appifactEmbed.save(data)（オブジェクトのまま）。
  appifactEmbed.onLoad(fn) は他からの保存。board: "read" | "change" でボードを読める（appifactEmbed.onRead / read / change / show）。
  16,000 文字以内。localStorage / alert は使えない。ボタンは type='button'。
- table: {type, x, y, cols: {c1: {at, w}}, rows: {r1: {at, c1: "…"}}, fills: {r2: {c2: "green"|"#rrggbb"}}, heat: {cols: {c2: "blue"}}, size, textAlign}
  1 行目は見出し。列の w は一番長い語の文字数 × 10 + 26 以上。行・列の追加は update で rows/cols にエントリを足す。
- link: {type, x, y, href, title, kind}。320 × 56 のカード。kind: slides | motion | doc | design | dashboard | whiteboard。
- note / sticker は人のもの。作らない（付箋は yellow の rounded shape で作る）。face の sticker は投票なので数えてよい。
- 共通: groups（グループ id の配列。一緒に動く）、locked（true だと動かせない・変えられない）。
- rotation: 回転（度、時計回り、中心まわり）。このアプリの拡張で、Claude の Whiteboard では無視される。矢印は回転した要素の外接箱につながる。

## マインドマップ（自動レイアウト図）

アプリが配置する図。座標を計算しない。
- 新しく作る: diagram_create {outline: "中心\n- 枝\n  - 葉\n- 枝", x, y}（x, y はルートの中心。省略で画面中央）。
- ノードを足す: db_write で {type: "shape", kind: "rounded", text, color, dg: {d: <ルート id>, p: <親 id>, o: <順>}} を set する。
  x / y / w / h は書かなくてよい（書いても上書きされる）。色は親の枝に合わせる（第 1 階層は yellow〜purple、その下は hollow: true と stroke）。
- 付け替え・並べ替えは dg.p / dg.o を update。消すときは子孫も消す。枝（dg.gen のある stroke / arrow）は作らない・触らない。アプリが作り直す。
- ルートの diagram: {dir: right | left | both, edge: curve | elbow, mode: tree | organic, auto}。auto: false で自動配置を止める。

## 故障の木（FTA、自動レイアウト図）

上から下へ広がる木。アプリが配置し、ゲート・線・確率の表示（dg.gen の image / stroke / text）を作る。座標を計算しない。
- 新しく作る: diagram_create {kind: "fta", outline}。1 行目が頂上事象、字下げが下位の事象。
  項目の後ろに [AND] [OR] [2/3]（k/n）[XOR] [禁止] [PAND] でその事象の下のゲート（既定 OR）、
  [p=0.001] で基本事象の確率、[未展開] で未展開事象（ひし形）。子のない項目は基本事象（角丸四角）。
- ノードの拡張フィールド fta: {gate?: "or" | "and" | "kofn" | "xor" | "inhibit" | "pand", k?: 数, t?: "undev", p?: 確率}。
  ゲートや確率を変えるときは fta を update する。r（役割）はアプリが管理するので書かない。
- ノードを足す: {type: "shape", text, fta: {}, dg: {d: <ルート id>, p: <親 id>, o: <順>}} を set（形・色・位置はアプリが決める）。
- 向き: ルートの diagram.dir が "down"（上→下、既定）か "right"（左→右）。update で切り替える。
- 頂上事象の確率 Q は、基本事象の p から独立と仮定して計算され、ゲートの右に出る。

## ページ

ページを作るのは頼まれたときだけ。board/pages を update で {pages: {p<新番号>: {name, at: <最大+1>}}}。
ページの要素には page を書く。矢印は同じページの要素同士だけをつなぐ。
`;
