// マインドマップ
//
// tree:    部分木の高さを積み上げるツリー配置（右・左・両側）。毎回同じ結果になる。
// organic: ツリー配置（両側）を初期位置にして、物理（d3-force）で放射状に緩める。ルートと人が置いたノード（pin）は固定。

import type { El } from "../model";
import type { Box } from "../geometry";
import type { DiagramKind, DiagramOpts, DNode, GenSpec, LayoutResult } from "./types";
import { fitShape } from "./measure";
import { relax, SimNode, SimLink } from "./force";

const BRANCH_FILLS = ["blue", "green", "peach", "purple", "pink", "yellow"];
const BRANCH_INK: Record<string, string> = {
  blue: "blue", green: "green", purple: "purple", peach: "terracotta", pink: "#C2588A", yellow: "#B8901F", white: "ink",
};

export function branchInk(n: DNode): string {
  const b = n.branch?.el;
  if (!b) return "ink";
  const c = b.hollow ? b.stroke : b.color;
  if (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)) return c;
  return BRANCH_INK[String(c ?? "green")] ?? String(c ?? "ink");
}

const HGAP = (depth: number) => (depth === 0 ? 72 : 44);
const VGAP = (depth: number) => (depth === 0 ? 28 : 12);

// ---------------- ツリー配置 ----------------

function measure(n: DNode) {
  for (const c of n.children) measure(c);
  const g = VGAP(n.depth);
  const sum = n.children.reduce((s, c) => s + c.th, 0) + g * Math.max(0, n.children.length - 1);
  n.th = Math.max(n.h, sum);
}

function place(n: DNode, x: number, top: number, side: 1 | -1) {
  n.side = side;
  n.x = side > 0 ? x : x - n.w;
  n.y = top + (n.th - n.h) / 2;
  const g = VGAP(n.depth);
  const block = n.children.reduce((s, c) => s + c.th, 0) + g * Math.max(0, n.children.length - 1);
  let cy = top + (n.th - block) / 2;
  const cx = side > 0 ? n.x + n.w + HGAP(n.depth) : n.x - HGAP(n.depth);
  for (const c of n.children) {
    place(c, cx, cy, side);
    cy += c.th + g;
  }
}

/** 第 1 階層を左右に分ける。side の指定があればそれに従い、なければ高さが半分になる所で分ける（時計回り） */
function splitSides(root: DNode, dir: DiagramOpts["dir"]): { right: DNode[]; left: DNode[] } {
  const kids = root.children;
  if (dir === "right") return { right: kids, left: [] };
  if (dir === "left") return { right: [], left: kids };
  const fixed = kids.some((c) => c.el.dg?.side === "l" || c.el.dg?.side === "r");
  if (fixed) {
    return {
      right: kids.filter((c) => c.el.dg?.side !== "l"),
      left: kids.filter((c) => c.el.dg?.side === "l").reverse(),
    };
  }
  const total = kids.reduce((s, c) => s + c.th, 0);
  const right: DNode[] = [], left: DNode[] = [];
  let acc = 0;
  for (const c of kids) {
    if (right.length === 0 || acc + c.th / 2 <= total / 2) {
      right.push(c);
      acc += c.th;
    } else left.push(c);
  }
  return { right, left: left.reverse() };
}

function layoutTree(root: DNode, dir: DiagramOpts["dir"]) {
  for (const c of root.children) measure(c);
  root.side = 1;
  const { right, left } = splitSides(root, dir);
  const cyRoot = root.y + root.h / 2;
  const g = VGAP(0);
  for (const [list, side] of [[right, 1], [left, -1]] as [DNode[], 1 | -1][]) {
    if (!list.length) continue;
    const block = list.reduce((s, c) => s + c.th, 0) + g * (list.length - 1);
    let top = cyRoot - block / 2;
    const x = side > 0 ? root.x + root.w + HGAP(0) : root.x - HGAP(0);
    for (const c of list) {
      place(c, x, top, side);
      top += c.th + g;
    }
  }
}

// ---------------- 枝 ----------------

function walk(n: DNode, fn: (n: DNode) => void) {
  fn(n);
  for (const c of n.children) walk(c, fn);
}

/** 三次ベジェを折れ線にして、ペン線（stroke）にする */
function curveStroke(a: [number, number], b: [number, number], color: string, width: number): Omit<El, "id"> {
  const dx = (b[0] - a[0]) * 0.5;
  const c1 = [a[0] + dx, a[1]], c2 = [b[0] - dx, b[1]];
  const pts: [number, number][] = [];
  const N = 14;
  for (let i = 0; i <= N; i++) {
    const t = i / N, u = 1 - t;
    pts.push([
      u * u * u * a[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * b[0],
      u * u * u * a[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * b[1],
    ]);
  }
  return lineStroke(pts, color, width);
}

function lineStroke(pts: [number, number][], color: string, width: number): Omit<El, "id"> {
  const x = Math.min(...pts.map((p) => p[0])), y = Math.min(...pts.map((p) => p[1]));
  const r = (v: number) => Math.round(v * 10) / 10;
  return { type: "stroke", x: r(x), y: r(y), points: pts.flatMap((p) => [r(p[0] - x), r(p[1] - y)]), color, width };
}

/** 中心どうしを結ぶ線を、矩形の縁で切る */
function clipToBox(c: [number, number], toward: [number, number], w: number, h: number): [number, number] {
  const dx = toward[0] - c[0], dy = toward[1] - c[1];
  if (!dx && !dy) return c;
  const t = Math.min(dx ? w / 2 / Math.abs(dx) : Infinity, dy ? h / 2 / Math.abs(dy) : Infinity);
  return [c[0] + dx * Math.min(t, 1), c[1] + dy * Math.min(t, 1)];
}

function edges(root: DNode, opts: DiagramOpts, organic: boolean): GenSpec[] {
  const out: GenSpec[] = [];
  walk(root, (n) => {
    const p = n.parent;
    if (!p) return;
    const ink = branchInk(n);
    const width = p.depth === 0 ? 3 : 2;
    if (organic) {
      const pc: [number, number] = [p.x + p.w / 2, p.y + p.h / 2], nc: [number, number] = [n.x + n.w / 2, n.y + n.h / 2];
      out.push({ key: n.id, el: lineStroke([clipToBox(pc, nc, p.w, p.h), clipToBox(nc, pc, n.w, n.h)], ink, width) });
      return;
    }
    if (opts.edge === "elbow") {
      out.push({
        key: n.id,
        // bends: 親の縁から間隔の真ん中まで横 → 縦 → 子へ横（親子の高さが近くても直角に折る）
        el: {
          type: "arrow", from: p.id, to: n.id, fromSide: n.side > 0 ? "right" : "left", toSide: n.side > 0 ? "left" : "right", head: "none", color: ink,
          bends: ["h", Math.round(n.side > 0 ? p.w / 2 + HGAP(p.depth) / 2 : -p.w / 2 - HGAP(p.depth) / 2)],
        },
      });
      return;
    }
    const a: [number, number] = [n.side > 0 ? p.x + p.w : p.x, p.y + p.h / 2];
    const b: [number, number] = [n.side > 0 ? n.x : n.x + n.w, n.y + n.h / 2];
    out.push({ key: n.id, el: curveStroke(a, b, ink, width) });
  });
  return out;
}

// ---------------- オーガニック（物理） ----------------

function layoutOrganic(root: DNode, live?: { fixed: Set<string>; ticks: number }) {
  if (!live) layoutTree(root, "both");
  const rc: [number, number] = [root.x + root.w / 2, root.y + root.h / 2];
  const nodes: SimNode[] = [];
  const links: SimLink[] = [];
  walk(root, (n) => {
    const s: SimNode = { id: n.id, w: n.w, h: n.h, x: n.x + n.w / 2, y: n.y + n.h / 2 };
    const pin = n.el.dg?.pin;
    if (n === root || live?.fixed.has(n.id)) {
      s.fx = s.x;
      s.fy = s.y;
    } else if (Array.isArray(pin) && pin.length === 2) {
      if (!live) {
        s.x = rc[0] + Number(pin[0]);
        s.y = rc[1] + Number(pin[1]);
      }
      s.fx = s.x;
      s.fy = s.y;
    }
    nodes.push(s);
    if (n.parent) links.push({ source: n.parent.id, target: n.id, distance: (Math.max(n.w, n.h) + Math.max(n.parent.w, n.parent.h)) / 2 + (n.depth === 1 ? 70 : 36) });
  });
  relax(nodes, links, live ? { ticks: live.ticks, alpha: 0.25 } : { ticks: 300 });
  const by = new Map(nodes.map((s) => [s.id, s]));
  walk(root, (n) => {
    if (n === root) return;
    const s = by.get(n.id)!;
    n.x = s.x! - n.w / 2;
    n.y = s.y! - n.h / 2;
  });
}

// ---------------- 種類の定義 ----------------

export const mindmap: DiagramKind = {
  id: "mindmap",
  label: "マインドマップ",
  defaults: { dir: "both", edge: "curve", mode: "tree", auto: true },

  size(n) {
    if (n.depth === 0) return fitShape(n.el.text ?? "", n.el.size, 320, { w: 140, h: 60 });
    return fitShape(n.el.text ?? "", n.el.size, n.depth === 1 ? 260 : 240, { w: 64, h: 36 });
  },

  layout(root, opts, live): LayoutResult {
    const organic = opts.mode === "organic";
    if (organic) layoutOrganic(root, live);
    else layoutTree(root, opts.dir ?? "both");
    const boxes = new Map<string, Box>();
    walk(root, (n) => boxes.set(n.id, { x: Math.round(n.x), y: Math.round(n.y), w: n.w, h: n.h }));
    // 枝は丸めた位置から引く
    walk(root, (n) => { const b = boxes.get(n.id)!; n.x = b.x; n.y = b.y; });
    return { boxes, gen: edges(root, opts, organic) };
  },

  nodeStyle(depth, bi, branchEl) {
    if (depth === 0) return { type: "shape", kind: "rounded", color: "#2F2D57", size: "large" };
    if (depth === 1) return { type: "shape", kind: "rounded", color: BRANCH_FILLS[bi % BRANCH_FILLS.length] };
    const ink = branchEl ? BRANCH_INK[String(branchEl.color)] ?? (typeof branchEl.color === "string" && branchEl.color.startsWith("#") ? branchEl.color : "ink") : "ink";
    return { type: "shape", kind: "rounded", hollow: true, stroke: ink, ...(depth >= 3 ? { size: "small" } : {}) };
  },
};
