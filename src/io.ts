// ファイル入出力。Tauri 上ではネイティブのダイアログと Rust コマンド、
// ブラウザ（pnpm dev）ではファイル選択とダウンロードで代用する。

import { invoke } from "@tauri-apps/api/core";

export const isTauri = typeof (window as any).__TAURI_INTERNALS__ !== "undefined";
/** claude.ai のアーティファクトとして動いている（window.claude.use がある） */
export const isArtifact = !isTauri && typeof (window as any).claude?.use === "function";

/** アーティファクトの機能（db, assets, user, sample, downloads）。使えなければ null */
export async function cap<T = any>(name: string): Promise<T | null> {
  if (!isArtifact) return null;
  try {
    return ((await (window as any).claude.use(name)) as T) ?? null;
  } catch {
    return null;
  }
}

/** アーティファクトでファイルを渡す（downloads）。渡せたら true */
async function artifactSave(filename: string, data: Blob | string): Promise<boolean> {
  const d = await cap<any>("downloads");
  if (!d) throw new Error("このページではファイルを保存できません");
  try {
    await d.save({ filename, data });
    return true;
  } catch (e: any) {
    if (e?.code === "declined") return false;
    throw new Error(e?.message ?? e?.code ?? String(e));
  }
}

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

export async function download(name: string, text: string): Promise<boolean> {
  if (isArtifact) return artifactSave(name, new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return true;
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
  } else if (isArtifact) {
    // アーティファクトでは window.open が使えないので、普通のリンクとして開く
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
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
  if (isArtifact) return dialog(msg);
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

// ---------- 書き出し・バックアップ・全画面 ----------

/** バイナリ（base64）かテキストを保存する。Tauri は保存ダイアログ、ブラウザはダウンロード */
export async function saveBinary(name: string, ext: string, data: string, base64: boolean, mime: string) {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const p = await save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (typeof p !== "string") return;
    if (base64) await invoke("write_base64", { path: p, data });
    else await invoke("write_text", { path: p, contents: data });
    return;
  }
  const blob = base64 ? new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mime }) : new Blob([data], { type: mime });
  if (isArtifact) {
    await artifactSave(name, blob);
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ブラウザ版のバックアップは IndexedDB に置く（localStorage では足りないことがある）
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open("whiteboard-player", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = fn(db.transaction("kv", mode).objectStore("kv"));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export async function backupWrite(text: string) {
  if (isTauri) await invoke("backup_write", { contents: text });
  else await idbDo("readwrite", (s) => s.put(text, "backup"));
}
export async function backupRead(): Promise<string | null> {
  if (isTauri) return invoke<string | null>("backup_read");
  return ((await idbDo("readonly", (s) => s.get("backup"))) as string | undefined) ?? null;
}
export async function backupClear() {
  if (isTauri) await invoke("backup_clear");
  else await idbDo("readwrite", (s) => s.delete("backup"));
}

export async function setFullscreen(on: boolean) {
  try {
    if (isTauri) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setFullscreen(on);
    } else if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    else if (!on && document.fullscreenElement) await document.exitFullscreen();
  } catch {}
}

/** ページの中に出す確認ダイアログ（アーティファクトでは confirm が使えない） */
export function dialog(msg: string, ok = "OK", cancel = "キャンセル"): Promise<boolean> {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "wb-dialog-back";
    const box = document.createElement("div");
    box.className = "wb-dialog";
    box.setAttribute("role", "dialog");
    const p = document.createElement("p");
    p.textContent = msg;
    const row = document.createElement("div");
    row.className = "wb-dialog-row";
    const no = document.createElement("button");
    no.textContent = cancel;
    const yes = document.createElement("button");
    yes.textContent = ok;
    yes.className = "primary";
    row.append(no, yes);
    box.append(p, row);
    back.appendChild(box);
    const done = (v: boolean) => {
      back.remove();
      document.removeEventListener("keydown", key, true);
      resolve(v);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(false); }
      else if (e.key === "Enter") { e.stopPropagation(); e.preventDefault(); done(true); }
    };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    back.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (e.target === back) done(false); });
    document.addEventListener("keydown", key, true);
    document.body.appendChild(back);
    yes.focus();
  });
}
