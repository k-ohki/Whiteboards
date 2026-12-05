// Claude Whiteboard のデータモデルと、書き出しファイルの読み書き
//
// ファイル形式（claude-whiteboard v1）:
// {
//   "format": "claude-whiteboard", "version": 1,
//   "source": "https://claude.ai/artifact/…",   // 任意
//   "docs": { "board/meta": {...}, "board/pages": {...}, "elements/e1": {...}, ... },
//   "assets": { "<blob id>": "data:image/png;base64,..." }   // _blob/<id> の中身
// }
// docs はアーティファクトのデータベースのパスと中身をそのまま写したもの。
// 互換のため、docs だけのオブジェクトや [{path, data}] の配列も読み込める。

export type Pt = [number, number];

export interface El {
  id: string;
  type: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  page?: string;
  groups?: string[];
  locked?: boolean;
  [k: string]: any;
}

export interface Page {
  id: string;
  name: string;
  at: number;
  gone?: boolean;
}

export interface Board {
  title: string;
  order: string[];
  els: Map<string, El>;
  pages: Page[];
  meta: Record<string, any>; // board/meta の title/order 以外（pinnedStyle 等）を保持
  pagesExtra: Record<string, any>;
  otherDocs: Record<string, any>; // comments 等、編集しないが保持するドキュメント
  assets: Record<string, string>;
  source?: string;
}

export const FORMAT = "claude-whiteboard";

export function emptyBoard(): Board {
  return {
    title: "無題のボード",
    order: [],
    els: new Map(),
    pages: [{ id: "p1", name: "ページ 1", at: 1 }],
    meta: {},
    pagesExtra: {},
    otherDocs: {},
    assets: {},
  };
}

function isObj(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** さまざまな形の JSON を docs（パス → ドキュメント）に正規化する */
function toDocs(raw: any): { docs: Record<string, any>; assets: Record<string, string>; source?: string } {
  let assets: Record<string, string> = {};
  let source: string | undefined;
  let docs: Record<string, any> = {};

  if (isObj(raw) && raw.format === FORMAT) {
    docs = isObj(raw.docs) ? raw.docs : {};
    if (isObj(raw.assets)) assets = raw.assets;
    if (typeof raw.source === "string") source = raw.source;
  } else if (Array.isArray(raw)) {
    // [{path, data}] や [{id, collection, data}] の配列
    for (const d of raw) {
      if (!isObj(d)) continue;
      const path = d.path ?? (d.collection && d.id ? `${d.collection}/${d.id}` : undefined);
      if (typeof path === "string") docs[path] = d.data ?? d.doc ?? d.value;
    }
  } else if (isObj(raw)) {
    if (isObj(raw.docs)) docs = raw.docs;
    else docs = raw;
    if (isObj(raw.assets)) assets = raw.assets;
  }

  // elements をまとめた形 {"elements": {"e1": {...}}} にも対応
  if (isObj(docs.elements)) {
    for (const [id, el] of Object.entries(docs.elements)) docs[`elements/${id}`] = el;
    delete docs.elements;
  }
  if (isObj(docs.board)) {
    for (const [k, v] of Object.entries(docs.board)) docs[`board/${k}`] = v;
    delete docs.board;
  }
  return { docs, assets, source };
}

export function parseBoard(text: string): Board {
  const raw = JSON.parse(text);
  const { docs, assets, source } = toDocs(raw);
  const b = emptyBoard();
  b.assets = assets;
  b.source = source;

  const meta = isObj(docs["board/meta"]) ? docs["board/meta"] : {};
  b.title = typeof meta.title === "string" && meta.title ? meta.title : "無題のボード";
  const { title: _t, order: _o, ...restMeta } = meta;
  b.meta = restMeta;

  for (const [path, doc] of Object.entries(docs)) {
    if (path.startsWith("elements/")) {
      const id = path.slice("elements/".length);
      if (!id || !isObj(doc) || typeof doc.type !== "string") continue;
      b.els.set(id, { ...doc, id } as El);
    } else if (path === "board/meta" || path === "board/pages" || path.startsWith("board/claim-")) {
      // 下で処理 / claim は作業中フレームなので捨てる
    } else {
      b.otherDocs[path] = doc;
    }
  }

  // 重なり順: meta.order → 残りはセクションを奥、それ以外を手前に
  const seen = new Set<string>();
  const order: string[] = [];
  if (Array.isArray(meta.order)) {
    for (const id of meta.order) {
      if (typeof id === "string" && b.els.has(id) && !seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }
  }
  const rest = [...b.els.keys()].filter((id) => !seen.has(id));
  const restSections = rest.filter((id) => b.els.get(id)!.type === "container");
  const restOthers = rest.filter((id) => b.els.get(id)!.type !== "container");
  b.order = [...restSections, ...order, ...restOthers];

  const pagesDoc = docs["board/pages"];
  if (isObj(pagesDoc) && isObj(pagesDoc.pages)) {
    const { pages, ...extra } = pagesDoc;
    b.pagesExtra = extra;
    const list: Page[] = [];
    for (const [id, p] of Object.entries(pagesDoc.pages as Record<string, any>)) {
      if (!isObj(p)) continue;
      list.push({ id, name: String(p.name ?? id), at: Number(p.at ?? 0), gone: !!p.gone });
    }
    list.sort((a, c) => a.at - c.at);
    if (list.some((p) => !p.gone)) b.pages = list;
  }
  // 要素が参照しているのに一覧にないページを補う
  const known = new Set(b.pages.map((p) => p.id));
  let at = Math.max(0, ...b.pages.map((p) => p.at));
  for (const el of b.els.values()) {
    const pid = el.page ?? "p1";
    if (!known.has(pid)) {
      known.add(pid);
      b.pages.push({ id: pid, name: pid === "p1" ? "ページ 1" : pid, at: ++at });
    }
  }
  return b;
}

/** ボードを docs（パス → ドキュメント）にする。アーティファクトのデータベースと同じ形 */
export function boardDocs(b: Board): Map<string, any> {
  const docs = new Map<string, any>();
  const order = b.order.filter((id) => b.els.has(id));
  docs.set("board/meta", { v: 1, ...b.meta, title: b.title, order });
  const pages: Record<string, any> = {};
  for (const p of b.pages) pages[p.id] = p.gone ? { name: p.name, at: p.at, gone: true } : { name: p.name, at: p.at };
  docs.set("board/pages", { ...b.pagesExtra, pages });
  for (const id of new Set([...order, ...b.els.keys()])) {
    const { id: _id, ...rest } = b.els.get(id)!;
    docs.set(`elements/${id}`, rest);
  }
  for (const [k, v] of Object.entries(b.otherDocs)) docs.set(k, v);
  return docs;
}

export function serializeBoard(b: Board): string {
  const docs: Record<string, any> = Object.fromEntries(boardDocs(b));

  // 使われている asset だけ残す
  const used: Record<string, string> = {};
  const json = JSON.stringify(docs);
  for (const [k, v] of Object.entries(b.assets)) if (json.includes(k)) used[k] = v;

  const out: any = { format: FORMAT, version: 1 };
  if (b.source) out.source = b.source;
  out.savedAt = new Date().toISOString();
  out.docs = docs;
  out.assets = used;
  return JSON.stringify(out, null, 1);
}

/** board/meta の中身をボードに当てる（order にない要素は今の順で後ろに残す） */
export function applyMeta(b: Board, m: any) {
  const { v: _v, title, order, ...rest } = m ?? {};
  if (typeof title === "string") b.title = title;
  if (Array.isArray(order)) {
    const seen = new Set<string>();
    const next: string[] = [];
    for (const id of order) if (typeof id === "string" && b.els.has(id) && !seen.has(id)) { seen.add(id); next.push(id); }
    for (const id of b.order) if (b.els.has(id) && !seen.has(id)) next.push(id);
    b.order = next;
  }
  b.meta = rest;
}

/** board/pages の中身をボードに当てる。不正なら Error */
export function applyPages(b: Board, d: any) {
  const { pages, ...extra } = d ?? {};
  if (!isObj(pages)) throw new Error("board/pages には pages（{<id>: {name, at}}）が必要");
  const list = Object.entries(pages)
    .filter(([, p]) => isObj(p))
    .map(([id, p]: [string, any]) => ({ id, name: String(p.name ?? id), at: Number(p.at ?? 0), ...(p.gone ? { gone: true } : {}) }));
  if (!list.some((p) => !p.gone)) throw new Error("ページが 1 つは必要です");
  list.sort((x, y) => x.at - y.at);
  b.pages = list;
  b.pagesExtra = extra;
}

export function pageOf(el: El): string {
  return el.page ?? "p1";
}

export function nextId(b: Board, n = 1): string[] {
  let max = 0;
  for (const id of b.els.keys()) {
    const m = /^e(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from({ length: n }, (_, i) => `e${max + 1 + i}`);
}

/** true なら、手元にない _blob/<id> をアーティファクトのアセットとして読む */
export let blobServed = false;
export function setBlobServed(v: boolean) {
  blobServed = v;
}

/** _blob/<id> などの画像参照を表示できる URL に解決する */
export function resolveSrc(b: Board, src: unknown): string | null {
  if (typeof src !== "string" || !src) return null;
  if (src.startsWith("data:")) return src;
  if (b.assets[src]) return b.assets[src];
  const m = /_blob\/([^/?#]+)/.exec(src);
  if (m && b.assets[m[1]]) return b.assets[m[1]];
  if (m && b.assets[`_blob/${m[1]}`]) return b.assets[`_blob/${m[1]}`];
  // アーティファクト版: アーティファクトのアセット（/_blob/<id>）をそのまま読む
  if (m && blobServed) return `/_blob/${m[1]}`;
  if (/^https?:\/\//.test(src)) return src;
  return null;
}

export interface Snapshot {
  title: string;
  order: string[];
  els: El[];
  pages: Page[];
}

export function snapshot(b: Board): Snapshot {
  return {
    title: b.title,
    order: [...b.order],
    els: [...b.els.values()].map((e) => structuredClone(e)),
    pages: b.pages.map((p) => ({ ...p })),
  };
}

export function restore(b: Board, s: Snapshot) {
  b.title = s.title;
  b.order = [...s.order];
  b.els = new Map(s.els.map((e) => [e.id, structuredClone(e)]));
  b.pages = s.pages.map((p) => ({ ...p }));
}
