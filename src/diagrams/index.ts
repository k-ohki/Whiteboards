// 自動レイアウト図の本体: 図の登録、ボードからの木の組み立て、再レイアウト、ノードの追加・移動
//
// 図の種類は DiagramKind として KINDS に登録する（今はマインドマップ）。
// relayoutAll は描画のたびに呼ばれてよい: 図ごとに内容の署名を取り、変わった図だけを配置し直す。
// 配置は同じ入力なら同じ結果になるので、Undo で戻した状態を配置し直しても何も変わらない。

import { Board, El, nextId, pageOf, Pt } from "../model";
import type { Box } from "../geometry";
import type { DiagramKind, DiagramOpts, DNode, LayoutResult } from "./types";
import { mindmap } from "./mindmap";
import { fta } from "./fta";
import { OTree, toOutline } from "./outline";

export type { DiagramOpts } from "./types";
export { parseOutline } from "./outline";

export const KINDS: Record<string, DiagramKind> = { mindmap, fta };

function isObj(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function kindOf(el: El | undefined): DiagramKind | null {
  return el && isObj(el.diagram) ? KINDS[el.diagram.kind] ?? null : null;
}

export function isRoot(el: El | undefined): boolean {
  return !!kindOf(el);
}

export function isGen(el: El | undefined): boolean {
  return !!el && isObj(el.dg) && !!el.dg.gen;
}

/** 生成要素の持ち主のノード（FTA のゲート g:<id> など）。キーが子の id ならその子 */
export function ownerOf(b: Board, el: El | undefined): El | null {
  if (!isGen(el) || typeof el!.dg.c !== "string") return null;
  const k = el!.dg.c as string;
  return b.els.get(k.includes(":") ? k.slice(k.indexOf(":") + 1) : k) ?? null;
}

/** 図のノード（ルートを含む）なら、そのルートの id */
export function rootIdOf(el: El | undefined): string | null {
  if (!el) return null;
  if (isRoot(el)) return el.id;
  if (isObj(el.dg) && !el.dg.gen && typeof el.dg.d === "string") return el.dg.d;
  return null;
}

export function optsOf(root: El): DiagramOpts {
  const k = kindOf(root)!;
  return { ...k.defaults, ...root.diagram, kind: k.id, v: 1 };
}

// ---------------- 木の組み立て ----------------

interface Tree {
  kind: DiagramKind;
  opts: DiagramOpts;
  root: DNode;
  nodes: Map<string, DNode>;
  gens: El[];
}

function orderIndex(b: Board): Map<string, number> {
  return new Map(b.order.map((id, i) => [id, i]));
}

function buildTree(b: Board, rootId: string): Tree | null {
  const rootEl = b.els.get(rootId);
  const kind = kindOf(rootEl);
  if (!rootEl || !kind) return null;
  const mk = (el: El): DNode => ({ id: el.id, el, parent: null, children: [], depth: 0, branch: null, w: 0, h: 0, x: el.x ?? 0, y: el.y ?? 0, th: 0, side: 1 });
  const root = mk(rootEl);
  const nodes = new Map<string, DNode>([[rootId, root]]);
  const gens: El[] = [];
  for (const el of b.els.values()) {
    if (!isObj(el.dg) || el.dg.d !== rootId || el.id === rootId) continue;
    if (el.dg.gen) gens.push(el);
    else nodes.set(el.id, mk(el));
  }
  const idx = orderIndex(b);
  const link = (n: DNode, p: DNode) => { n.parent = p; p.children.push(n); };
  for (const n of nodes.values()) {
    if (n === root) continue;
    const p = nodes.get(n.el.dg.p);
    if (!p) n.el.dg.p = rootId;
    link(n, p ?? root);
  }
  // 根から辿れない（親子が輪になっている）ノードはルートにつなぎ直す
  const seen = new Set<string>();
  const visit = (n: DNode) => { seen.add(n.id); for (const c of n.children) if (!seen.has(c.id)) visit(c); };
  visit(root);
  for (const n of nodes.values()) {
    if (seen.has(n.id)) continue;
    n.parent!.children = n.parent!.children.filter((c) => c !== n);
    n.el.dg.p = rootId;
    link(n, root);
    visit(n);
  }
  const ord = (n: DNode) => (typeof n.el.dg?.o === "number" ? n.el.dg.o : Infinity);
  const setDepth = (n: DNode, d: number, branch: DNode | null) => {
    n.depth = d;
    n.branch = branch;
    n.children.sort((a, c) => ord(a) - ord(c) || (idx.get(a.id) ?? 0) - (idx.get(c.id) ?? 0));
    for (const c of n.children) setDepth(c, d + 1, d === 0 ? c : branch);
  };
  setDepth(root, 0, null);
  for (const n of nodes.values()) {
    const s = kind.size(n);
    n.w = s.w;
    n.h = s.h;
  }
  return { kind, opts: optsOf(rootEl), root, nodes, gens };
}

// ---------------- 整える（壊れた参照・取り込み） ----------------

function removeEl(b: Board, id: string) {
  b.els.delete(id);
  const i = b.order.indexOf(id);
  if (i >= 0) b.order.splice(i, 1);
}

/**
 * 参照の壊れた dg を外し、図のノードから伸びた矢印の先にある独立したブロックを子として取り込む
 * （Claude 側やエージェントが dg なしでノードを足した場合、接続点から新しいブロックを引いた場合）。
 */
function normalize(b: Board, changed: Set<string>) {
  for (const el of [...b.els.values()]) {
    if (!isObj(el.dg)) continue;
    const r = b.els.get(el.dg.d);
    const ok = el.id !== el.dg.d && isRoot(r) && pageOf(r!) === pageOf(el);
    if (ok) continue;
    if (el.dg.gen) removeEl(b, el.id);
    else delete el.dg;
    changed.add(el.id);
  }
  const touches = new Map<string, number>();
  for (const e of b.els.values()) {
    if (e.type !== "arrow") continue;
    for (const k of ["from", "to"]) if (typeof e[k] === "string") touches.set(e[k], (touches.get(e[k]) ?? 0) + 1);
  }
  for (const a of b.els.values()) {
    if (a.type !== "arrow" || isObj(a.dg) || typeof a.from !== "string" || typeof a.to !== "string") continue;
    const from = b.els.get(a.from), to = b.els.get(a.to);
    const rid = rootIdOf(from);
    if (!rid || !to || to.type !== "shape" || isObj(to.dg) || isObj(to.diagram) || to.locked) continue;
    if (pageOf(to) !== pageOf(from!) || touches.get(to.id) !== 1) continue;
    to.dg = { d: rid, p: from!.id, o: nextOrder(b, from!.id) };
    a.dg = { d: rid, gen: "edge", c: to.id };
    changed.add(to.id);
    changed.add(a.id);
  }
}

function childrenOf(b: Board, parentId: string): El[] {
  const out: El[] = [];
  for (const e of b.els.values()) if (isObj(e.dg) && !e.dg.gen && e.dg.p === parentId) out.push(e);
  return out.sort((a, c) => (a.dg.o ?? 0) - (c.dg.o ?? 0));
}

function nextOrder(b: Board, parentId: string): number {
  let m = -1;
  for (const c of childrenOf(b, parentId)) if (typeof c.dg.o === "number") m = Math.max(m, c.dg.o);
  return m + 1;
}

function renumber(list: El[]) {
  list.forEach((e, i) => { e.dg.o = i; });
}

// ---------------- 配置の反映 ----------------

const sigCache = new WeakMap<Board, Map<string, string>>();

function signature(b: Board, rootId: string): string {
  const parts: string[] = [];
  for (const e of b.els.values()) if (e.id === rootId || (isObj(e.dg) && e.dg.d === rootId)) parts.push(JSON.stringify(e));
  return parts.sort().join("\n");
}

function same(a: number | undefined, v: number) {
  return typeof a === "number" && Math.abs(a - v) < 0.01;
}

function apply(b: Board, t: Tree, res: LayoutResult, changed: Set<string>, skip?: Set<string>) {
  for (const [id, p] of res.patch ?? []) {
    const el = b.els.get(id);
    if (!el) continue;
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined) delete el[k];
      else el[k] = v;
    }
    changed.add(id);
  }
  for (const [id, bx] of res.boxes) {
    if (skip?.has(id)) continue;
    const el = b.els.get(id);
    if (!el) continue;
    if (same(el.x, bx.x) && same(el.y, bx.y) && same(el.w, bx.w) && same(el.h, bx.h)) continue;
    Object.assign(el, { x: bx.x, y: bx.y, w: bx.w, h: bx.h });
    changed.add(id);
  }
  // 枝: 子ごとに 1 つ。同じ子・同じ type のものは id を使い回す
  const byKey = new Map<string, El>();
  for (const g of t.gens) {
    if (typeof g.dg.c === "string" && !byKey.has(g.dg.c)) byKey.set(g.dg.c, g);
    else { removeEl(b, g.id); changed.add(g.id); }
  }
  const page = t.root.el.page;
  const fresh: { key: string; el: Omit<El, "id"> }[] = [];
  for (const spec of res.gen) {
    const ex = byKey.get(spec.key);
    byKey.delete(spec.key);
    if (ex && ex.type === spec.el.type) {
      const before = JSON.stringify(ex);
      for (const k of Object.keys(ex)) if (!["id", "dg", "page"].includes(k) && !(k in spec.el)) delete ex[k];
      Object.assign(ex, spec.el);
      if (JSON.stringify(ex) !== before) changed.add(ex.id);
      continue;
    }
    if (ex) { removeEl(b, ex.id); changed.add(ex.id); }
    fresh.push(spec);
  }
  for (const g of byKey.values()) { removeEl(b, g.id); changed.add(g.id); }
  if (!fresh.length) return;
  const ids = nextId(b, fresh.length);
  // 枝はノードより奥に入れる
  let at = b.order.length;
  for (const id of t.nodes.keys()) { const i = b.order.indexOf(id); if (i >= 0) at = Math.min(at, i); }
  fresh.forEach((spec, i) => {
    const el = { ...spec.el, id: ids[i], dg: { d: t.root.id, gen: "edge", c: spec.key } } as unknown as El;
    if (page) el.page = page;
    b.els.set(el.id, el);
    b.order.splice(at + i, 0, el.id);
    changed.add(el.id);
  });
}

/** 変わった図を配置し直す。変わった要素の id を返す */
export function relayoutAll(b: Board): Set<string> {
  const changed = new Set<string>();
  normalize(b, changed);
  let cache = sigCache.get(b);
  if (!cache) sigCache.set(b, (cache = new Map()));
  for (const el of [...b.els.values()]) {
    if (!isRoot(el)) continue;
    const opts = optsOf(el);
    if (opts.auto === false) continue;
    const sig = signature(b, el.id);
    if (cache.get(el.id) === sig) continue;
    const t = buildTree(b, el.id);
    if (!t) continue;
    apply(b, t, t.kind.layout(t.root, t.opts), changed);
    cache.set(el.id, signature(b, el.id));
  }
  return changed;
}

/** ドラッグ中のプレビュー（オーガニックのみ）: 今の位置から物理で少し緩める。fixed は動かさない */
export function liveRelax(b: Board, rootId: string, fixed: Set<string>): boolean {
  const t = buildTree(b, rootId);
  if (!t || t.opts.mode !== "organic") return false;
  apply(b, t, t.kind.layout(t.root, t.opts, { fixed, ticks: 6 }), new Set(), fixed);
  return true;
}

// ---------------- 集合 ----------------

/** 図の要素すべて（ルート・ノード・枝） */
export function members(b: Board, rootId: string): string[] {
  const out = [rootId];
  for (const e of b.els.values()) if (isObj(e.dg) && e.dg.d === rootId && e.id !== rootId) out.push(e.id);
  return out;
}

/** ノードとその子孫、それにつながる枝。ルートなら図の全部 */
export function subtree(b: Board, id: string): string[] {
  const el = b.els.get(id);
  if (isRoot(el)) return members(b, id);
  if (!rootIdOf(el)) return [id];
  const set = new Set([id]);
  const rec = (p: string) => { for (const c of childrenOf(b, p)) if (!set.has(c.id)) { set.add(c.id); rec(c.id); } };
  rec(id);
  for (const e of b.els.values()) if (isGen(e) && typeof e.dg.c === "string" && set.has(e.dg.c.replace(/^[a-z]+:/, ""))) set.add(e.id);
  return [...set];
}

// ---------------- 作る・足す ----------------

function depthOf(b: Board, id: string): { depth: number; branch: El | null; root: El | null } {
  let el = b.els.get(id), depth = 0, branch: El | null = null;
  const seen = new Set<string>();
  while (el && !isRoot(el) && isObj(el.dg) && !seen.has(el.id)) {
    seen.add(el.id);
    branch = el;
    el = b.els.get(el.dg.p);
    depth++;
  }
  return { depth, branch, root: el && isRoot(el) ? el : null };
}

function newNode(b: Board, parentId: string, text: string, id: string, o: number): El | null {
  const parent = b.els.get(parentId);
  const rootId = rootIdOf(parent);
  if (!parent || !rootId) return null;
  const root = b.els.get(rootId)!;
  const { depth, branch } = depthOf(b, parentId);
  const kind = kindOf(root)!;
  const bi = depth === 0 ? childrenOf(b, rootId).length : 0;
  const style = kind.nodeStyle(depth + 1, bi, branch);
  const it = kind.parseItem?.(text) ?? { text, props: {} };
  const el = { type: "shape", ...style, ...mergeProps(style, it.props), id, text: it.text || text, x: parent.x ?? 0, y: parent.y ?? 0, w: 100, h: 40, dg: { d: rootId, p: parentId, o } } as El;
  if (root.page) el.page = root.page;
  return el;
}

/** 子を足す（ボードには入れない。呼ぶ側が addElements する） */
export function makeChild(b: Board, parentId: string, text = "トピック"): El | null {
  return newNode(b, parentId, text, nextId(b)[0], nextOrder(b, parentId));
}

/** 兄弟を足す（すぐ後ろ）。ルートなら子 */
export function makeSibling(b: Board, id: string, text = "トピック"): El | null {
  const el = b.els.get(id);
  if (!el || isRoot(el)) return makeChild(b, id, text);
  if (!isObj(el.dg)) return null;
  const n = newNode(b, el.dg.p, text, nextId(b)[0], (el.dg.o ?? 0) + 0.5);
  if (n && el.dg.side) n.dg.side = el.dg.side;
  return n;
}

/** makeChild / makeSibling で作ったノードを入れたあと、兄弟の順を整数に振り直す */
export function settle(b: Board, el: El) {
  if (isObj(el.dg)) renumber(childrenOf(b, el.dg.p));
}

/** アウトラインから図を作る。center はルートの中心 */
export function createFromOutline(b: Board, kindId: string, tree: OTree, center: Pt): El[] {
  const kind = KINDS[kindId];
  if (!kind) return [];
  let count = 0;
  const cnt = (t: OTree) => { count++; t.children.forEach(cnt); };
  cnt(tree);
  const ids = nextId(b, count);
  let k = 0;
  const out: El[] = [];
  const rootId = ids[k++];
  const item = (t: string) => kind.parseItem?.(t) ?? { text: t, props: {} };
  const ri = item(tree.text);
  out.push({ type: "shape", ...kind.nodeStyle(0, 0, null), ...ri.props, id: rootId, text: ri.text, x: Math.round(center[0] - 80), y: Math.round(center[1] - 30), w: 160, h: 60, diagram: { kind: kindId, v: 1, ...kind.defaults } } as El);
  const rec = (t: OTree, parentId: string, depth: number, branch: El | null) => {
    t.children.forEach((c, i) => {
      const style = kind.nodeStyle(depth + 1, i, branch);
      const it = item(c.text);
      const el = { type: "shape", ...style, ...mergeProps(style, it.props), id: ids[k++], text: it.text, x: 0, y: 0, w: 100, h: 40, dg: { d: rootId, p: parentId, o: i } } as El;
      out.push(el);
      rec(c, el.id, depth + 1, depth === 0 ? el : branch);
    });
  };
  rec(tree, rootId, 0, null);
  return out;
}

/** ノードの既定の見た目と、アウトラインから読んだ項目を合わせる（fta などの入れ子は中身を合わせる） */
function mergeProps(style: Partial<El>, props: Partial<El>): Partial<El> {
  const out: Partial<El> = { ...props };
  for (const [k, v] of Object.entries(props)) if (isObj(v) && isObj((style as any)[k])) (out as any)[k] = { ...(style as any)[k], ...v };
  return out;
}

// ---------------- 並べ替え・付け替え ----------------

/** 兄弟の中で 1 つ前・後ろへ */
export function reorder(b: Board, id: string, dir: -1 | 1): boolean {
  const el = b.els.get(id);
  if (!el || !isObj(el.dg) || el.dg.gen) return false;
  const sib = childrenOf(b, el.dg.p);
  const i = sib.indexOf(el), j = i + dir;
  if (i < 0 || j < 0 || j >= sib.length) return false;
  [sib[i], sib[j]] = [sib[j], sib[i]];
  renumber(sib);
  return true;
}

function center(bx: Box): Pt {
  return [bx.x + bx.w / 2, bx.y + bx.h / 2];
}

/** ドロップ先のノード（自分の部分木は除く） */
export function dropTarget(b: Board, id: string, at: Pt, boxOf: (id: string) => Box | null): string | null {
  const rid = rootIdOf(b.els.get(id));
  if (!rid || rid === id) return null;
  const own = new Set(subtree(b, id));
  let hit: string | null = null, best = -1;
  const idx = orderIndex(b);
  for (const m of members(b, rid)) {
    if (own.has(m) || isGen(b.els.get(m))) continue;
    const bx = boxOf(m);
    if (!bx || at[0] < bx.x - 6 || at[0] > bx.x + bx.w + 6 || at[1] < bx.y - 6 || at[1] > bx.y + bx.h + 6) continue;
    const i = idx.get(m) ?? 0;
    if (i > best) { best = i; hit = m; }
  }
  return hit;
}

/**
 * ノードを動かし終えたとき: 他のノードの上なら付け替え、そうでなければ
 * ツリーでは兄弟の中での順（と左右）を位置から決め、オーガニックではその場所に固定（pin）する。
 */
export function dropNode(b: Board, id: string, at: Pt, boxOf: (id: string) => Box | null): boolean {
  const el = b.els.get(id);
  const rid = rootIdOf(el);
  if (!el || !rid || rid === id || !isObj(el.dg)) return false;
  const root = b.els.get(rid)!;
  const opts = optsOf(root);
  const tgt = dropTarget(b, id, at, boxOf);
  if (tgt && tgt !== el.dg.p) {
    el.dg.p = tgt;
    el.dg.o = nextOrder(b, tgt);
    delete el.dg.side;
    delete el.dg.pin;
    return true;
  }
  const rb = boxOf(rid);
  if (!rb) return false;
  const rc = center(rb);
  if (opts.mode === "organic") {
    el.dg.pin = [Math.round(at[0] - rc[0]), Math.round(at[1] - rc[1])];
    return true;
  }
  const sib = childrenOf(b, el.dg.p);
  if (opts.kind === "fta") {
    // 上から下へ広がる図: 兄弟は上の行から、同じ行は左から右の順（縦積みは 2 列で 1 行ずつ）
    const pos = (e: El): Pt => (e === el ? at : center(boxOf(e.id) ?? rb));
    const row = (e: El) => Math.round(pos(e)[1] / 24);
    renumber(sib.sort((a, c) => row(a) - row(c) || pos(a)[0] - pos(c)[0]));
    return true;
  }
  const cy = (e: El) => (e === el ? at[1] : center(boxOf(e.id) ?? rb)[1]);
  if (el.dg.p === rid && (opts.dir ?? "both") === "both") {
    const sideOf = (e: El) => ((e === el ? at[0] : center(boxOf(e.id) ?? rb)[0]) < rc[0] ? "l" : "r");
    for (const e of sib) e.dg.side = sideOf(e);
    const right = sib.filter((e) => e.dg.side === "r").sort((a, c) => cy(a) - cy(c));
    const left = sib.filter((e) => e.dg.side === "l").sort((a, c) => cy(c) - cy(a));
    renumber([...right, ...left]);
    return true;
  }
  renumber(sib.sort((a, c) => cy(a) - cy(c)));
  return true;
}

/** オーガニックの固定（pin）を全部外す */
export function unpinAll(b: Board, rootId: string) {
  for (const id of members(b, rootId)) { const e = b.els.get(id); if (isObj(e?.dg)) delete e!.dg.pin; }
}

/** 自動レイアウトをやめて、普通の要素に戻す */
export function unwrap(b: Board, rootId: string) {
  for (const id of members(b, rootId)) {
    const e = b.els.get(id);
    if (!e) continue;
    delete e.dg;
    delete e.diagram;
  }
}

/** アウトライン（Markdown）にする */
export function outlineOf(b: Board, rootId: string): string {
  const t = buildTree(b, rootId);
  if (!t) return "";
  const conv = (n: DNode): OTree => ({ text: t.kind.itemText?.(n.el) ?? String(n.el.text ?? ""), children: n.children.map(conv) });
  return toOutline(conv(t.root));
}

/** 図の木（FTA の計算などに使う） */
export function treeOf(b: Board, rootId: string): DNode | null {
  return buildTree(b, rootId)?.root ?? null;
}
