// ボード（または選択範囲）を PNG / SVG / PDF にする
//
// 描画済みの DOM（#world）を html-to-image で画像にする。
// 動く埋め込み（html）は別オリジンの iframe なので写らない。題のタブだけが残る。
// 画面スケッチの iframe は同一オリジン（スクリプトなし）なので、そのまま写る。

import type { Box } from "./geometry";

export type ExportFormat = "png" | "svg" | "pdf";

export interface ExportResult {
  /** 保存する中身。png / pdf は base64、svg はテキスト */
  data: string;
  base64: boolean;
  mime: string;
  ext: string;
}

export async function exportWorld(world: HTMLElement, box: Box, format: ExportFormat, only: Set<string> | null, background: string): Promise<ExportResult> {
  const { toPng, toSvg } = await import("html-to-image");
  const pad = 32;
  const W = Math.ceil(box.w + pad * 2), H = Math.ceil(box.h + pad * 2);
  const filter = (node: HTMLElement) => {
    if (!(node instanceof HTMLElement)) return true;
    if (node.classList.contains("embed-frame") || node.classList.contains("shield") || node.classList.contains("vote-badge")) return false;
    if (only && node.classList.contains("el") && !only.has(node.dataset.id ?? "")) return false;
    return true;
  };
  const opts = {
    width: W,
    height: H,
    backgroundColor: background,
    filter,
    cacheBust: false,
    skipFonts: true,
    style: { transform: `translate(${pad - box.x}px, ${pad - box.y}px)`, width: `${W}px`, height: `${H}px` },
  };
  // 何かの読み込みに失敗したら、画面スケッチを外してもう一度試す
  const withFallback = async <T>(fn: (o: typeof opts) => Promise<T>): Promise<T> => {
    try {
      return await fn(opts);
    } catch {
      return fn({ ...opts, filter: (n: HTMLElement) => filter(n) && !(n instanceof HTMLElement && n.classList.contains("sketch-frame")) });
    }
  };
  if (format === "svg") {
    const url = await withFallback((o) => toSvg(world, o));
    const text = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    return { data: text, base64: false, mime: "image/svg+xml", ext: "svg" };
  }
  const png = await withFallback((o) => toPng(world, { ...o, pixelRatio: 2 }));
  const b64 = png.slice(png.indexOf(",") + 1);
  if (format === "png") return { data: b64, base64: true, mime: "image/png", ext: "png" };
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ orientation: W >= H ? "landscape" : "portrait", unit: "px", format: [W, H], hotfixes: ["px_scaling"], compress: true });
  pdf.addImage(png, "PNG", 0, 0, W, H);
  const out = pdf.output("datauristring");
  return { data: out.slice(out.indexOf(",") + 1), base64: true, mime: "application/pdf", ext: "pdf" };
}
