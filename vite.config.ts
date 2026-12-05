import { defineConfig, Plugin } from "vite";
import { GUIDE } from "./src/agent-guide";

// チャットの Claude がアーティファクトを読んだとき（read_artifact は index.html を返す）に、
// ボードの場所と形式が分かるよう、ガイドを index.html に入れる（アーティファクト用のビルドだけ）
const ARTIFACT_NOTE = `# このアーティファクトのボードを編集するエージェントへ

このページは Whiteboard Player（Claude Whiteboard 互換のホワイトボード）です。
ボードはこのアーティファクトのデータベースにあり、開いている画面はそれを購読して、すぐに表示を変えます。
- 読む: db_get / db_list / db_query（このアーティファクトの slug で）。書く: db_write。
- パスは Claude Whiteboard と同じ: board/meta、board/pages、elements/<id>、board/claim-<id>。
- 以下のガイドのツールとの違い:
  - db_write の op は set / merge / update / delete。フィールドを消すには値に {"__delete__": true} を書く（null ではない）。
  - get_context / get_layout / diagram_create / show はない。ユーザーの選択・表示範囲は分からないので、場所は空いている所を選ぶ。
  - 画像は upload_asset でアップロードし、src に "_blob/<id>" を書く。
  - マインドマップ・故障の木は、ノード（dg 付きの shape）を書けば、ページを開いている人の画面で配置される（ゲート・線は画面側が作る）。
- 書き込みのたびに、開いている人の画面が光り、Ctrl+Z で戻せる。ボードを作り直さず、変わる要素だけを書く。

`;

function artifactGuide(): Plugin {
  return {
    name: "artifact-guide",
    transformIndexHtml(html) {
      const text = (ARTIFACT_NOTE + GUIDE).replace(/<\/script/gi, "<\\/script");
      return html.replace("</head>", `  <script type="text/markdown" id="agent-guide">\n${text}\n</script>\n</head>`);
    },
  };
}

// Tauri 用の Vite 設定
// GitHub Pages では /<リポジトリ名>/ 配下に置くので、PAGES_BASE で base を変える
// アーティファクト用（--mode artifact）は相対パスで dist-artifact に出す
export default defineConfig(({ mode }) => ({
  base: mode === "artifact" ? "./" : process.env.PAGES_BASE ?? "/",
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  plugins: mode === "artifact" ? [artifactGuide()] : [],
  build: {
    target: "es2022",
    outDir: mode === "artifact" ? "dist-artifact" : "dist",
    sourcemap: false,
  },
}));
