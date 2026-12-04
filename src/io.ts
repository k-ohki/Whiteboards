// ファイル入出力。Tauri 上ではネイティブのダイアログと Rust コマンド、
// ブラウザ（pnpm dev）ではファイル選択とダウンロードで代用する。

import { invoke } from "@tauri-apps/api/core";

export const isTauri = typeof (window as any).__TAURI_INTERNALS__ !== "undefined";

const FILTERS = [{ name: "Claude Whiteboard", extensions: ["json"] }];

export async function pickOpen(): Promise<{ path: string | null; text: string } | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const p = await open({ multiple: false, filters: FILTERS });
    if (typeof p !== "string") return null;
    return { path: p, text: await readText(p) };
  }
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = ".json,application/json";
    inp.onchange = async () => {
      const f = inp.files?.[0];
      resolve(f ? { path: null, text: await f.text() } : null);
    };
    inp.click();
  });
}

export async function pickSave(suggested: string): Promise<string | null> {
  if (!isTauri) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const p = await save({ defaultPath: suggested, filters: FILTERS });
  return typeof p === "string" ? p : null;
}

export async function readText(path: string): Promise<string> {
  return invoke<string>("read_text", { path });
}

export async function writeText(path: string, contents: string): Promise<void> {
  await invoke("write_text", { path, contents });
}

export function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function initialFile(): Promise<string | null> {
  if (!isTauri) return null;
  try {
    return await invoke<string | null>("initial_file");
  } catch {
    return null;
  }
}

export async function openUrl(url: string) {
  if (!/^https?:\/\//.test(url)) return;
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.open(url, "_blank", "noopener");
}

export async function setWindowTitle(t: string) {
  document.title = t;
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(t);
  } catch {}
}

export async function askYesNo(msg: string): Promise<boolean> {
  if (isTauri) {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return ask(msg, { title: "Whiteboard Player", kind: "warning" });
  }
  return window.confirm(msg);
}

export async function onCloseRequested(isDirty: () => boolean) {
  if (!isTauri) {
    window.addEventListener("beforeunload", (e) => {
      if (isDirty()) e.preventDefault();
    });
    return;
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  await w.onCloseRequested(async (e) => {
    if (isDirty() && !(await askYesNo("保存していない変更があります。閉じますか？"))) e.preventDefault();
  });
}

export function fileToDataUrl(f: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(f);
  });
}
