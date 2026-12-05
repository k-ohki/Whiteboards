// アーティファクトとして公開するための引数を出す（依存なし）。
//
//   pnpm artifact          ビルドしてから出す
//   node scripts/artifact.mjs   ビルド済みの dist-artifact/ から出す
//
// 出力（JSON 1 つ）:
//   publish:  publish_files にそのまま渡す {title, icon, files: [{as, path}]}（path は絶対パス）
//   declare:  declare_capabilities の capabilities
//   steps:    手順

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const cfg = JSON.parse(readFileSync(join(root, "artifact.config.json"), "utf8"));
const out = join(root, cfg.outDir);
if (!existsSync(join(out, "index.html"))) {
  console.error(`${cfg.outDir}/index.html がありません。先に \`${cfg.build}\` を実行してください。`);
  process.exit(1);
}

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push({ as: relative(out, p).split(sep).join("/"), path: p });
  }
};
walk(out);
files.sort((a, b) => (a.as === "index.html" ? -1 : b.as === "index.html" ? 1 : a.as.localeCompare(b.as)));

console.log(JSON.stringify({
  publish: { title: cfg.title, icon: cfg.icon, files },
  declare: { capabilities: cfg.capabilities },
  steps: [
    `list_artifacts で title "${cfg.title}" を探す。あれば get_artifact で version を取り、その slug と version（base_version）で publish_files（mode: "replace"、title と icon は省く）。`,
    "なければ publish_files（slug なし）で新しく作る。",
    "新しく作ったとき、または capabilities を変えたときは、続けて declare_capabilities（read_declaration の version を base_version に）。",
    "ボードの中身はアーティファクトのデータベースにあるので、作り直しても消えない。最初は空のボードで開く。",
  ],
}, null, 2));
