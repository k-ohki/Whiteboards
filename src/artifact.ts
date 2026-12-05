// アーティファクト版の同期。
//
// claude.ai のアーティファクトとして動くとき、ボードをアーティファクトのデータベース（db）に置く。
// パスと中身は Claude Whiteboard と同じ（board/meta, board/pages, elements/<id>, board/claim-<id>）なので、
// チャットの Claude は db_get / db_list / db_write でこのボードを直接読み書きできる。
//
// - 読む: board と elements のコレクションを購読し、変わったドキュメントだけボードに当てる（iframe は作り直さない）。
// - 書く: 人の変更のあと、ボードを docs にして前回との差分だけ set / delete する（1 ドキュメントずつ、後勝ち）。
// - claim: board/claim-<id> は画面の「作業中」の枠にだけ使い、ボードには入れない。
// - 画像: 手元の data URI（_blob/local-xxx）は assets にアップロードし、src を _blob/<id> に書き換える。

import { Board, El, boardDocs, parseBoard, applyMeta, applyPages, FORMAT } from "./model";

export type SyncStatus = "connecting" | "syncing" | "synced" | "offline" | "readonly" | "error";

export interface SyncHooks {
  board(): Board;
  /** ドラッグ中・文字の編集中など、外からの変更を当てたくないとき */
  busy(): boolean;
  /** 最初の読み込み */
  loaded(b: Board): void;
  /** 外からの変更を当てる直前（履歴に積む） */
  beforeRemote(): void;
  /** 外からの変更を当てた後（再描画・強調・通知） */
  afterRemote(ids: string[], count: number): void;
  claim(id: string, data: any | null): void;
  status(s: SyncStatus, detail?: string): void;
  insertOrder(el: El): void;
  toast(msg: string): void;
}

type DocChange = { type: "added" | "modified" | "removed"; doc: { id: string; data(): any } };

const CLAIM = "board/claim-";

/** キーの順に左右されない JSON（同じ中身かどうかを比べる用） */
export function canon(v: any): string {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  return JSON.stringify(v ?? null);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ArtifactSync {
  ready = false;
  readOnly = false;
  /** db にある（と分かっている）ドキュメントの中身 */
  private cache = new Map<string, string>();
  private pending = new Map<string, any | null>();
  private applyTimer = 0;
  private flushTimer = 0;
  private flushing = false;
  private again = false;
  private uploaded = new Map<string, string>(); // 手元の asset key → アップロード後の id
  private first = { board: null as Map<string, any> | null, elements: null as Map<string, any> | null };
  private unsub: (() => void)[] = [];

  constructor(private db: any, private assets: any | null, private h: SyncHooks) {}

  start() {
    this.h.status("connecting");
    const timer = setTimeout(() => { if (!this.ready) this.h.status("offline", "データベースに接続できません。しばらくすると自動でつながります"); }, 10_000);
    for (const coll of ["board", "elements"] as const) {
      this.unsub.push(this.db.collection(coll).onSnapshot(
        (snap: any) => {
          if (!this.ready) {
            if (snap.metadata?.fromCache) return; // 確定した最初の結果を待つ
            this.first[coll] = new Map(snap.docs.map((d: any) => [`${coll}/${d.id}`, d.data()]));
            if (this.first.board && this.first.elements) {
              clearTimeout(timer);
              this.init();
            }
            return;
          }
          for (const c of snap.docChanges() as DocChange[]) this.remote(`${coll}/${c.doc.id}`, c.type === "removed" ? null : c.doc.data());
          this.scheduleApply(0);
        },
        (e: any) => {
          clearTimeout(timer);
          this.h.status("error", e?.code === "revoked" ? "このボードを読めなくなりました" : `データベースのエラー: ${e?.code ?? e}`);
        },
      ));
    }
  }

  private init() {
    const docs: Record<string, any> = {};
    for (const m of [this.first.board!, this.first.elements!]) {
      for (const [path, data] of m) {
        if (path.startsWith(CLAIM)) {
          this.h.claim(path.slice(CLAIM.length), data);
          continue;
        }
        docs[path] = data;
        this.cache.set(path, canon(data));
      }
    }
    this.first = { board: null, elements: null };
    const b = parseBoard(JSON.stringify({ format: FORMAT, version: 1, docs }));
    this.ready = true;
    this.h.loaded(b);
    this.h.status(this.readOnly ? "readonly" : "synced");
  }

  // ---------------- 外からの変更 ----------------

  private remote(path: string, data: any | null) {
    if (path.startsWith(CLAIM)) return this.h.claim(path.slice(CLAIM.length), data);
    if (data === null) {
      if (!this.cache.has(path)) return;
      this.cache.delete(path);
    } else {
      const s = canon(data);
      if (this.cache.get(path) === s) return; // 自分の書き込みが戻ってきた
      this.cache.set(path, s);
    }
    this.pending.set(path, data);
  }

  private scheduleApply(ms: number) {
    clearTimeout(this.applyTimer);
    this.applyTimer = window.setTimeout(() => this.applyRemote(), ms);
  }

  private applyRemote() {
    if (!this.pending.size) return;
    if (this.h.busy()) return this.scheduleApply(300);
    const b = this.h.board();
    const changes = [...this.pending];
    this.pending.clear();
    this.h.beforeRemote();
    const ids: string[] = [];
    let meta: any = null;
    for (const [path, data] of changes) {
      if (path === "board/meta") meta = data;
      else if (path === "board/pages") {
        if (data) try { applyPages(b, data); } catch {}
      } else if (path.startsWith("elements/")) {
        const id = path.slice("elements/".length);
        ids.push(id);
        if (data === null || typeof data.type !== "string") {
          b.els.delete(id);
          b.order = b.order.filter((x) => x !== id);
        } else {
          const el = { ...structuredClone(data), id } as El;
          const had = b.els.has(id);
          b.els.set(id, el);
          if (!had || !b.order.includes(id)) this.h.insertOrder(el);
        }
      } else if (data === null) delete b.otherDocs[path];
      else b.otherDocs[path] = structuredClone(data);
    }
    // 重なり順は、要素が揃ってから当てる（meta が先に届いても順が崩れないように）
    const m = meta ?? this.cachedDoc("board/meta");
    if (m) applyMeta(b, m);
    this.h.afterRemote(ids, changes.length);
  }

  private cachedDoc(path: string): any {
    const s = this.cache.get(path);
    return s ? JSON.parse(s) : null;
  }

  // ---------------- 手元の変更を書く ----------------

  /** 人の変更のあとに呼ぶ。少し待ってまとめて書く */
  schedule(ms = 400) {
    if (this.readOnly) return;
    clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => void this.flush(), ms);
  }

  get busyWriting() {
    return this.flushing;
  }

  private async flush() {
    if (!this.ready || this.readOnly) return;
    if (this.flushing) {
      this.again = true;
      return;
    }
    if (this.h.busy()) return this.schedule(500);
    this.flushing = true;
    this.again = false;
    try {
      await this.uploadAssets();
      const docs = boardDocs(this.h.board());
      const ops: { path: string; data: any | null; s: string | null }[] = [];
      for (const [path, data] of docs) {
        const s = canon(data);
        if (this.cache.get(path) !== s) ops.push({ path, data, s });
      }
      for (const path of this.cache.keys()) if (!docs.has(path)) ops.push({ path, data: null, s: null });
      // 要素を先に、重なり順（meta）を後に書く
      ops.sort((a, b) => rank(a.path) - rank(b.path));
      if (ops.length > 8) this.h.status("syncing", `0 / ${ops.length}`);
      else if (ops.length) this.h.status("syncing");
      let done = 0;
      let failed = false;
      for (let i = 0; i < ops.length && !failed; i += 4) {
        const batch = ops.slice(i, i + 4);
        const res = await Promise.all(batch.map((op) => this.write(op)));
        done += batch.length;
        if (ops.length > 8) this.h.status("syncing", `${done} / ${ops.length}`);
        failed = res.includes(false);
      }
      if (this.readOnly) this.h.status("readonly");
      else if (failed) this.schedule(2500);
      else if (!this.again) this.h.status("synced");
    } finally {
      this.flushing = false;
      if (this.again && !this.readOnly) this.schedule(50);
    }
  }

  /** 1 件書く。失敗したら cache を戻して false */
  private async write(op: { path: string; data: any | null; s: string | null }): Promise<boolean> {
    const prev = this.cache.get(op.path);
    if (op.s === null) this.cache.delete(op.path);
    else this.cache.set(op.path, op.s);
    const ref = this.db.doc(op.path);
    for (let attempt = 0; ; attempt++) {
      try {
        if (op.data === null) await ref.delete();
        else await ref.set(op.data);
        return true;
      } catch (e: any) {
        const code = e?.code ?? "unavailable";
        if (code === "unavailable" && attempt === 0) {
          await sleep(300 + Math.random() * 500);
          continue;
        }
        if (prev === undefined) this.cache.delete(op.path);
        else this.cache.set(op.path, prev);
        if (code === "invalid_argument") {
          if (op.s && op.s.length > 250_000) this.h.toast(`${op.path} が大きすぎて保存できません（256KB まで）`);
          else this.setReadOnly();
        } else if (code === "quota_exceeded") this.h.toast("データベースの容量の上限です。要素を減らしてください: " + (e?.message ?? ""));
        else if (code === "revoked") this.setReadOnly();
        else if (code !== "resource_exhausted") this.h.toast(`保存できませんでした（${code}）`);
        return false;
      }
    }
  }

  setReadOnly() {
    if (this.readOnly) return;
    this.readOnly = true;
    clearTimeout(this.flushTimer);
    this.h.status("readonly");
    this.h.toast("このボードを変更する権限がありません。変更は保存されません");
  }

  /** 手元の data URI の画像を assets に上げ、src を _blob/<id> に書き換える */
  private async uploadAssets() {
    const b = this.h.board();
    for (const el of b.els.values()) {
      if (typeof el.src !== "string") continue;
      const m = /^_blob\/(local-[^/?#]+)$/.exec(el.src);
      if (!m) continue;
      const key = m[1];
      const url = b.assets[key];
      if (!url?.startsWith("data:")) continue;
      let id = this.uploaded.get(key);
      if (!id && this.assets) {
        try {
          const res = await this.assets.upload(await (await fetch(url)).blob());
          id = String(res.id);
          this.uploaded.set(key, id);
          b.assets[id] = url; // 表示用に手元にも残す
        } catch (e: any) {
          this.h.toast(`画像をアップロードできませんでした（${e?.code ?? e}）`);
        }
      }
      if (id) el.src = `_blob/${id}`;
      else if (url.length < 190_000) el.src = url; // アップロードできないときは、小さければ埋め込む
    }
  }
}

function rank(path: string) {
  if (path.startsWith("elements/")) return 0;
  if (path === "board/pages") return 1;
  if (path === "board/meta") return 3;
  return 2;
}

/** 書き出し用: アーティファクトのアセットを data URI にして b.assets に入れる */
export async function inlineServedAssets(b: Board) {
  const ids = new Set<string>();
  for (const el of b.els.values()) {
    const m = typeof el.src === "string" ? /_blob\/([^/?#]+)/.exec(el.src) : null;
    if (m && !b.assets[m[1]]) ids.add(m[1]);
  }
  for (const id of ids) {
    try {
      const blob = await (await fetch(`/_blob/${id}`)).blob();
      b.assets[id] = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(blob);
      });
    } catch {}
  }
}
