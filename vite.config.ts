import { defineConfig } from "vite";

// Tauri 用の Vite 設定
// GitHub Pages では /<リポジトリ名>/ 配下に置くので、PAGES_BASE で base を変える
export default defineConfig({
  base: process.env.PAGES_BASE ?? "/",
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: false,
  },
});
