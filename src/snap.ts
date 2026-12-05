// 動かす・サイズを変えるときの吸着（スマートガイド・等間隔・グリッド）

import type { Box } from "./geometry";

export interface Guides {
  v: { x: number; y1: number; y2: number }[];
  h: { y: number; x1: number; x2: number }[];
  gaps: { x1: number; y1: number; x2: number; y2: number }[];
}

export const emptyGuides = (): Guides => ({ v: [], h: [], gaps: [] });

const xLines = (b: Box) => [b.x, b.x + b.w / 2, b.x + b.w];
const yLines = (b: Box) => [b.y, b.y + b.h / 2, b.y + b.h];

/** 動かしている箱 box を、ほかの箱 others の端・中心・等間隔に吸着させる */
export function snapMove(box: Box, others: Box[], th: number): { dx: number; dy: number; guides: Guides } {
  let bestX: { d: number; adj: number } | null = null;
  let bestY: { d: number; adj: number } | null = null;
  for (const o of others) {
    for (const a of xLines(box)) for (const c of xLines(o)) {
      const d = Math.abs(c - a);
      if (d <= th && (!bestX || d < bestX.d)) bestX = { d, adj: c - a };
    }
    for (const a of yLines(box)) for (const c of yLines(o)) {
      const d = Math.abs(c - a);
      if (d <= th && (!bestY || d < bestY.d)) bestY = { d, adj: c - a };
    }
  }
  // 等間隔（左右の隣、上下の隣の真ん中）
  const gaps: Guides["gaps"] = [];
  const eq = equalGap(box, others, th);
  if (eq.x && (!bestX || eq.x.d < bestX.d)) bestX = { d: eq.x.d, adj: eq.x.adj };
  if (eq.y && (!bestY || eq.y.d < bestY.d)) bestY = { d: eq.y.d, adj: eq.y.adj };
  const dx = bestX?.adj ?? 0, dy = bestY?.adj ?? 0;
  const moved: Box = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
  const guides = linesFor(moved, others, !!bestX, !!bestY);
  if (eq.x && bestX && Math.abs(bestX.adj - eq.x.adj) < 0.01) {
    const my = moved.y + moved.h / 2;
    gaps.push({ x1: eq.x.a.x + eq.x.a.w, y1: my, x2: moved.x, y2: my }, { x1: moved.x + moved.w, y1: my, x2: eq.x.b.x, y2: my });
  }
  if (eq.y && bestY && Math.abs(bestY.adj - eq.y.adj) < 0.01) {
    const mx = moved.x + moved.w / 2;
    gaps.push({ x1: mx, y1: eq.y.a.y + eq.y.a.h, x2: mx, y2: moved.y }, { x1: mx, y1: moved.y + moved.h, x2: mx, y2: eq.y.b.y });
  }
  guides.gaps = gaps;
  return { dx, dy, guides };
}

function equalGap(box: Box, others: Box[], th: number) {
  let x: { d: number; adj: number; a: Box; b: Box } | null = null;
  let y: { d: number; adj: number; a: Box; b: Box } | null = null;
  const rowMates = others.filter((o) => o.y < box.y + box.h && box.y < o.y + o.h);
  const left = rowMates.filter((o) => o.x + o.w <= box.x + th).sort((p, q) => q.x + q.w - (p.x + p.w))[0];
  const right = rowMates.filter((o) => o.x >= box.x + box.w - th).sort((p, q) => p.x - q.x)[0];
  if (left && right) {
    const target = (left.x + left.w + right.x - box.w) / 2;
    const d = Math.abs(target - box.x);
    if (d <= th && target > left.x + left.w && target + box.w < right.x) x = { d, adj: target - box.x, a: left, b: right };
  }
  const colMates = others.filter((o) => o.x < box.x + box.w && box.x < o.x + o.w);
  const up = colMates.filter((o) => o.y + o.h <= box.y + th).sort((p, q) => q.y + q.h - (p.y + p.h))[0];
  const down = colMates.filter((o) => o.y >= box.y + box.h - th).sort((p, q) => p.y - q.y)[0];
  if (up && down) {
    const target = (up.y + up.h + down.y - box.h) / 2;
    const d = Math.abs(target - box.y);
    if (d <= th && target > up.y + up.h && target + box.h < down.y) y = { d, adj: target - box.y, a: up, b: down };
  }
  return { x, y };
}

/** box の端・中心と一致しているほかの箱との間に線を引く */
export function linesFor(box: Box, others: Box[], vx = true, hy = true): Guides {
  const g = emptyGuides();
  for (const o of others) {
    if (vx) for (const a of xLines(box)) for (const c of xLines(o)) {
      if (Math.abs(a - c) < 0.5) g.v.push({ x: a, y1: Math.min(box.y, o.y), y2: Math.max(box.y + box.h, o.y + o.h) });
    }
    if (hy) for (const a of yLines(box)) for (const c of yLines(o)) {
      if (Math.abs(a - c) < 0.5) g.h.push({ y: a, x1: Math.min(box.x, o.x), x2: Math.max(box.x + box.w, o.x + o.w) });
    }
  }
  return g;
}

/** 1 本の値を、候補の線の近いものに吸着させる */
export function snapValue(v: number, lines: number[], th: number): number | null {
  let best: number | null = null, bd = th;
  for (const c of lines) {
    const d = Math.abs(c - v);
    if (d <= bd) { bd = d; best = c; }
  }
  return best;
}

export const GRID = 24;
export const toGrid = (v: number) => Math.round(v / GRID) * GRID;
