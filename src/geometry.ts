// 図形の輪郭と矢印の経路

import type { Pt } from "./model";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SIDES = ["top", "right", "bottom", "left"] as const;
export type Side = (typeof SIDES)[number];

/** 図形の種類ごとの SVG パス（0,0 から w,h の箱に収める） */
export function shapePath(kind: string, w: number, h: number): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  switch (kind) {
    case "rect":
      return `M0 0H${w}V${h}H0Z`;
    case "ellipse":
      return `M${r(w / 2)} 0A${r(w / 2)} ${r(h / 2)} 0 1 1 ${r(w / 2)} ${h}A${r(w / 2)} ${r(h / 2)} 0 1 1 ${r(w / 2)} 0Z`;
    case "diamond":
      return `M${r(w / 2)} 0L${w} ${r(h / 2)}L${r(w / 2)} ${h}L0 ${r(h / 2)}Z`;
    case "pill": {
      const rr = Math.min(w, h) / 2;
      return roundRect(w, h, rr);
    }
    case "hexagon": {
      const d = Math.min(w * 0.22, h * 0.5);
      return `M${r(d)} 0H${r(w - d)}L${w} ${r(h / 2)}L${r(w - d)} ${h}H${r(d)}L0 ${r(h / 2)}Z`;
    }
    case "parallelogram": {
      const d = Math.min(w * 0.2, h * 0.6);
      return `M${r(d)} 0H${w}L${r(w - d)} ${h}H0Z`;
    }
    case "database": {
      const ry = Math.min(h * 0.14, 18);
      return `M0 ${r(ry)}A${r(w / 2)} ${r(ry)} 0 0 1 ${w} ${r(ry)}V${r(h - ry)}A${r(w / 2)} ${r(ry)} 0 0 1 0 ${r(h - ry)}Z` +
        `M0 ${r(ry)}A${r(w / 2)} ${r(ry)} 0 0 0 ${w} ${r(ry)}`;
    }
    case "queue": {
      const rx = Math.min(w * 0.12, 18);
      return `M${r(rx)} 0H${r(w - rx)}A${r(rx)} ${r(h / 2)} 0 0 1 ${r(w - rx)} ${h}H${r(rx)}A${r(rx)} ${r(h / 2)} 0 0 1 ${r(rx)} 0Z` +
        `M${r(w - rx)} 0A${r(rx)} ${r(h / 2)} 0 0 0 ${r(w - rx)} ${h}`;
    }
    case "document": {
      const wv = Math.min(h * 0.14, 16);
      return `M0 0H${w}V${r(h - wv)}C${r(w * 0.75)} ${r(h - wv * 2.4)} ${r(w * 0.25)} ${r(h + wv * 0.8)} 0 ${r(h - wv)}Z`;
    }
    case "cloud": {
      return `M${r(w * 0.25)} ${r(h * 0.82)}` +
        `C${r(w * 0.02)} ${r(h * 0.84)} ${r(w * 0.0)} ${r(h * 0.5)} ${r(w * 0.18)} ${r(h * 0.46)}` +
        `C${r(w * 0.14)} ${r(h * 0.18)} ${r(w * 0.42)} ${r(h * 0.06)} ${r(w * 0.52)} ${r(h * 0.24)}` +
        `C${r(w * 0.62)} ${r(h * 0.04)} ${r(w * 0.9)} ${r(h * 0.12)} ${r(w * 0.84)} ${r(h * 0.4)}` +
        `C${r(w * 1.02)} ${r(h * 0.44)} ${r(w * 1.0)} ${r(h * 0.84)} ${r(w * 0.78)} ${r(h * 0.82)}Z`;
    }
    case "person": {
      // 頭と胴体のアイコン形
      const hr = Math.min(w, h) * 0.2;
      return `M${r(w / 2 - hr)} ${r(hr * 1.1)}A${r(hr)} ${r(hr)} 0 1 1 ${r(w / 2 + hr)} ${r(hr * 1.1)}A${r(hr)} ${r(hr)} 0 1 1 ${r(w / 2 - hr)} ${r(hr * 1.1)}Z` +
        `M${r(w * 0.1)} ${h}C${r(w * 0.1)} ${r(h * 0.55)} ${r(w * 0.3)} ${r(hr * 2.4)} ${r(w / 2)} ${r(hr * 2.4)}C${r(w * 0.7)} ${r(hr * 2.4)} ${r(w * 0.9)} ${r(h * 0.55)} ${r(w * 0.9)} ${h}Z`;
    }
    case "rounded":
    default:
      return roundRect(w, h, Math.min(14, w / 2, h / 2));
  }
}

function roundRect(w: number, h: number, rr: number): string {
  return `M${rr} 0H${w - rr}A${rr} ${rr} 0 0 1 ${w} ${rr}V${h - rr}A${rr} ${rr} 0 0 1 ${w - rr} ${h}H${rr}A${rr} ${rr} 0 0 1 0 ${h - rr}V${rr}A${rr} ${rr} 0 0 1 ${rr} 0Z`;
}

/** 文字を置ける内側の余白（図形の種類ごと） */
export function textInset(kind: string, w: number, h: number): Box {
  const pad = 12;
  switch (kind) {
    case "ellipse":
    case "cloud":
      return { x: w * 0.15, y: h * 0.15, w: w * 0.7, h: h * 0.7 };
    case "diamond":
      return { x: w * 0.25, y: h * 0.25, w: w * 0.5, h: h * 0.5 };
    case "hexagon":
    case "parallelogram":
      return { x: w * 0.2, y: pad, w: w * 0.6, h: h - pad * 2 };
    case "database":
      return { x: pad, y: Math.min(h * 0.28, 36), w: w - pad * 2, h: h - Math.min(h * 0.28, 36) - pad };
    case "person":
      return { x: w * 0.15, y: h * 0.55, w: w * 0.7, h: h * 0.42 };
    case "document":
      return { x: pad, y: pad, w: w - pad * 2, h: h - pad * 2 - 10 };
    default:
      return { x: pad, y: pad / 1.5, w: w - pad * 2, h: h - pad * 1.33 };
  }
}

export function center(b: Box): Pt {
  return [b.x + b.w / 2, b.y + b.h / 2];
}

export function sidePoint(b: Box, s: Side): Pt {
  switch (s) {
    case "top":
      return [b.x + b.w / 2, b.y];
    case "bottom":
      return [b.x + b.w / 2, b.y + b.h];
    case "left":
      return [b.x, b.y + b.h / 2];
    case "right":
      return [b.x + b.w, b.y + b.h / 2];
  }
}

const DIR: Record<Side, Pt> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
const isH = (s: Side) => s === "left" || s === "right";

function autoSides(a: Box, b: Box): [Side, Side] {
  const [ax, ay] = center(a);
  const [bx, by] = center(b);
  const dx = bx - ax, dy = by - ay;
  // 横に離れている度合い（箱の大きさで正規化）で決める
  const gx = Math.abs(dx) - (a.w + b.w) / 2;
  const gy = Math.abs(dy) - (a.h + b.h) / 2;
  if (gx >= gy) return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

function sideToward(b: Box, p: Pt): Side {
  const [cx, cy] = center(b);
  const dx = (p[0] - cx) / Math.max(b.w, 1), dy = (p[1] - cy) / Math.max(b.h, 1);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

export function asSide(s: unknown): Side | null {
  return typeof s === "string" && (SIDES as readonly string[]).includes(s) ? (s as Side) : null;
}

export type End = { box: Box } | { pt: Pt };

/** 矢印の経路（直角の折れ線）を求める */
export function routeArrow(from: End, to: End, fromSide: Side | null, toSide: Side | null, bends?: unknown): Pt[] {
  // bends 指定: ["v"|"h", n1, n2, ...]
  if ("box" in from && "box" in to && Array.isArray(bends) && (bends[0] === "v" || bends[0] === "h")) {
    const r = routeBends(from.box, to.box, bends as any[]);
    if (r) return r;
  }

  if ("pt" in from && "pt" in to) return [from.pt, to.pt];

  if ("box" in from && "pt" in to) {
    const s = fromSide ?? sideToward(from.box, to.pt);
    const p = sidePoint(from.box, s);
    return elbowToPoint(p, s, to.pt);
  }
  if ("pt" in from && "box" in to) {
    const s = toSide ?? sideToward(to.box, from.pt);
    const p = sidePoint(to.box, s);
    return elbowToPoint(p, s, from.pt).reverse();
  }

  const A = (from as { box: Box }).box, B = (to as { box: Box }).box;
  let [sa, sb] = autoSides(A, B);
  if (fromSide) sa = fromSide;
  if (toSide) sb = toSide;
  if (fromSide && !toSide) sb = sideToward(B, sidePoint(A, sa));
  if (toSide && !fromSide) sa = sideToward(A, sidePoint(B, sb));
  return simplify(elbow(A, sa, B, sb));
}

function elbowToPoint(p: Pt, s: Side, q: Pt): Pt[] {
  if (isH(s)) {
    if (Math.abs(q[1] - p[1]) < 4 || Math.sign(q[0] - p[0]) !== DIR[s][0]) return [p, q];
    return [p, [q[0], p[1]], q];
  }
  if (Math.abs(q[0] - p[0]) < 4 || Math.sign(q[1] - p[1]) !== DIR[s][1]) return [p, q];
  return [p, [p[0], q[1]], q];
}

function elbow(A: Box, sa: Side, B: Box, sb: Side): Pt[] {
  const s = sidePoint(A, sa), e = sidePoint(B, sb);
  const da = DIR[sa], db = DIR[sb];
  const G = 32;
  const s1: Pt = [s[0] + da[0] * G, s[1] + da[1] * G];
  const e1: Pt = [e[0] + db[0] * G, e[1] + db[1] * G];

  if (isH(sa) && isH(sb)) {
    const facing = da[0] === -db[0] && (e[0] - s[0]) * da[0] > 0;
    if (facing) {
      if (Math.abs(s[1] - e[1]) < 44) return [s, e];
      const mx = (s[0] + e[0]) / 2;
      return [s, [mx, s[1]], [mx, e[1]], e];
    }
    if (da[0] === db[0]) {
      const X = da[0] > 0 ? Math.max(s1[0], e1[0]) : Math.min(s1[0], e1[0]);
      return [s, [X, s[1]], [X, e[1]], e];
    }
    // 向かい合っていない（裏側に回る）
    const midY = between(A, B, "y");
    return [s, s1, [s1[0], midY], [e1[0], midY], e1, e];
  }
  if (!isH(sa) && !isH(sb)) {
    const facing = da[1] === -db[1] && (e[1] - s[1]) * da[1] > 0;
    if (facing) {
      if (Math.abs(s[0] - e[0]) < 44) return [s, e];
      const my = (s[1] + e[1]) / 2;
      return [s, [s[0], my], [e[0], my], e];
    }
    if (da[1] === db[1]) {
      const Y = da[1] > 0 ? Math.max(s1[1], e1[1]) : Math.min(s1[1], e1[1]);
      return [s, [s[0], Y], [e[0], Y], e];
    }
    const midX = between(A, B, "x");
    return [s, s1, [midX, s1[1]], [midX, e1[1]], e1, e];
  }
  // 横 → 縦 / 縦 → 横
  if (isH(sa)) {
    const c: Pt = [e[0], s[1]];
    if ((c[0] - s[0]) * da[0] > 0 && (e[1] - c[1]) * -db[1] > 0) return [s, c, e];
    return [s, s1, [s1[0], e1[1]], e1, e];
  } else {
    const c: Pt = [s[0], e[1]];
    if ((c[1] - s[1]) * da[1] > 0 && (e[0] - c[0]) * -db[0] > 0) return [s, c, e];
    return [s, s1, [e1[0], s1[1]], e1, e];
  }
}

function between(A: Box, B: Box, axis: "x" | "y"): number {
  if (axis === "y") {
    if (A.y + A.h < B.y) return (A.y + A.h + B.y) / 2;
    if (B.y + B.h < A.y) return (B.y + B.h + A.y) / 2;
    return Math.max(A.y + A.h, B.y + B.h) + 32;
  }
  if (A.x + A.w < B.x) return (A.x + A.w + B.x) / 2;
  if (B.x + B.w < A.x) return (B.x + B.w + A.x) / 2;
  return Math.max(A.x + A.w, B.x + B.w) + 32;
}

/**
 * bends: ["v", 65, -160, -75]
 * 最初の脚の向き（v=縦 / h=横）と、中間の脚の位置。
 * 前半（3 つなら 2 つ）は from の中心から、残りは to の中心から測る。
 */
function routeBends(A: Box, B: Box, bends: any[]): Pt[] | null {
  const first = bends[0] as "v" | "h";
  const nums = bends.slice(1).map(Number);
  if (nums.some((n) => !Number.isFinite(n)) || nums.length > 12) return null;
  const [ax, ay] = center(A);
  const [bx, by] = center(B);
  const nFrom = Math.ceil(nums.length / 2);
  // 脚 i（1..n）の向き: first の反対から交互
  const legs: { dir: "v" | "h"; at: number }[] = nums.map((n, i) => {
    const dir: "v" | "h" = (i % 2 === 0) === (first === "v") ? "h" : "v";
    const fromA = i < nFrom;
    const at = dir === "h" ? (fromA ? ay : by) + n : (fromA ? ax : bx) + n;
    return { dir, at };
  });
  const pts: Pt[] = [];
  // 始点
  let cur: Pt;
  if (first === "v") {
    const target = legs.length ? legs[0].at : by;
    cur = [ax, target >= ay ? A.y + A.h : A.y];
  } else {
    const target = legs.length ? legs[0].at : bx;
    cur = [target >= ax ? A.x + A.w : A.x, ay];
  }
  pts.push(cur);
  for (const leg of legs) {
    cur = leg.dir === "h" ? [cur[0], leg.at] : [leg.at, cur[1]];
    pts.push(cur);
  }
  // 最後の脚: 直前の脚と直交
  const lastDir: "v" | "h" = legs.length ? legs[legs.length - 1].dir : first;
  const finalDir: "v" | "h" = legs.length ? (lastDir === "h" ? "v" : "h") : first === "v" ? "h" : "v";
  if (finalDir === "v") {
    cur = [bx, cur[1]];
    pts.push(cur);
    pts.push([bx, cur[1] <= by ? B.y : B.y + B.h]);
  } else {
    cur = [cur[0], by];
    pts.push(cur);
    pts.push([cur[0] <= bx ? B.x : B.x + B.w, by]);
  }
  return simplify(pts);
}

export function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2], b = out[out.length - 1];
      const col = (Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - p[0]) < 0.5) || (Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - p[1]) < 0.5);
      if (col) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** 折れ線の長さの中点 */
export function midOfPolyline(pts: Pt[]): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let half = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (half <= l && l > 0) {
      const t = half / l;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
    half -= l;
  }
  return pts[0] ?? [0, 0];
}

/** ペン線: 3 点以上は Catmull-Rom で滑らかに（同じ点が 2 回で角） */
export function smoothPath(points: number[]): string {
  const p: Pt[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) p.push([points[i], points[i + 1]]);
  if (p.length === 0) return "";
  if (p.length === 1) return `M${p[0][0]} ${p[0][1]}l0.01 0`;
  if (p.length === 2) return `M${p[0][0]} ${p[0][1]}L${p[1][0]} ${p[1][1]}`;
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] ?? p[i], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2] ?? p2;
    if (p1[0] === p2[0] && p1[1] === p2[1]) continue;
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0]} ${p2[1]}`;
  }
  return d;
}

export function boxUnion(bs: Box[]): Box | null {
  if (!bs.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const b of bs) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function contains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

// ---------- 回転 ----------

export function rotatePt(p: Pt, c: Pt, deg: number): Pt {
  if (!deg) return p;
  const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  const dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * cs - dy * sn, c[1] + dx * sn + dy * cs];
}

/** 回転した箱を囲む軸平行の箱 */
export function aabbRotated(b: Box, deg: number): Box {
  if (!deg) return b;
  const c = center(b);
  const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map((p) => rotatePt(p as Pt, c, deg));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function normDeg(d: number): number {
  let r = ((d % 360) + 360) % 360;
  if (r > 180) r -= 360;
  return Math.round(r * 10) / 10;
}
