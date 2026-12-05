// 故障の木（FTA: Fault Tree Analysis）
//
// 上から下へ広がる木。ノードは事象、子を持つ事象の下にゲート（AND / OR …）を置き、ゲートから子へ線を引く。
// - 頂上事象（ルート）・中間事象（子を持つ）: 長方形
// - 基本事象（子のない葉）: 楕円。未展開事象: ひし形
// ノードの拡張フィールド fta: {t?: "basic" | "undev", gate?: "or" | "and" | "xor" | "inhibit" | "pand" | "kofn", k?: number, p?: number, r?: 役割}
// ゲート・線・確率の表示はすべて生成要素（dg.gen）。Claude の Whiteboard では普通の画像・ペン線・テキストとして見える。
// 確率は基本事象の p から、事象が互いに独立とみなして計算する。

import type { El } from "../model";
import type { Box } from "../geometry";
import type { DiagramKind, DNode, GenSpec, LayoutResult } from "./types";
import { fitShape, wrapText } from "./measure";

export type Gate = "or" | "and" | "xor" | "inhibit" | "pand" | "kofn";
export const GATES: { id: Gate; label: string; title: string }[] = [
  { id: "or", label: "OR", title: "OR ゲート: 入力のどれか 1 つで起きる" },
  { id: "and", label: "AND", title: "AND ゲート: 入力がすべて起きると起きる" },
  { id: "kofn", label: "k/n", title: "k/n（多数決）ゲート: n 個の入力のうち k 個以上で起きる" },
  { id: "xor", label: "XOR", title: "排他的 OR ゲート: 入力のちょうど 1 つで起きる" },
  { id: "inhibit", label: "禁止", title: "禁止ゲート: 入力と条件（2 つ目以降の入力）がそろうと起きる" },
  { id: "pand", label: "PAND", title: "優先 AND ゲート: 入力が左から順に起きると起きる（確率は AND として計算）" },
];

type Role = "top" | "event" | "basic" | "undev";

const GATE_W = 40, GATE_H = 46;
const G_EV = 16; // 事象の下端 → ゲートの上端
const G_BUS = 22; // ゲートの下端 → 横線
const G_CHILD = 20; // 横線 → 子の上端
const HGAP = 20; // 隣の部分木との間
const INK = "#26251f";

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export function ftaOf(el: El): Record<string, any> {
  return isObj(el.fta) ? el.fta : {};
}

export function gateOf(el: El): Gate {
  const g = ftaOf(el).gate;
  return GATES.some((x) => x.id === g) ? g : "or";
}

function roleOf(n: DNode): Role {
  if (!n.parent) return "top";
  if (n.children.length) return "event";
  return ftaOf(n.el).t === "undev" ? "undev" : "basic";
}

const STYLE: Record<Role, Partial<El>> = {
  top: { kind: "rect", color: "peach", hollow: undefined, stroke: undefined },
  event: { kind: "rect", color: "yellow", hollow: undefined, stroke: undefined },
  basic: { kind: "ellipse", color: "blue", hollow: undefined, stroke: undefined },
  undev: { kind: "diamond", color: "white", hollow: undefined, stroke: undefined },
};

// ---------------- ゲートの絵（SVG） ----------------

const P_OR = "M4 44 Q20 35 36 44 Q36 17 20 2 Q4 17 4 44 Z";
const P_AND = "M4 44 L4 22 A16 19 0 0 1 36 22 L36 44 Z";

export function gateSvg(g: Gate, k?: number, n?: number): string {
  const s = `fill='white' stroke='${INK}' stroke-width='2' stroke-linejoin='round'`;
  let body: string;
  switch (g) {
    case "and": body = `<path d='${P_AND}' ${s}/>`; break;
    case "pand": body = `<path d='${P_AND}' ${s}/><path d='M12 40 L20 26 L28 40 Z' fill='none' stroke='${INK}' stroke-width='1.6'/>`; break;
    case "xor": body = `<path d='M4 40 Q20 31 36 40 Q36 15 20 2 Q4 15 4 40 Z' ${s}/><path d='M4 45 Q20 36 36 45' fill='none' stroke='${INK}' stroke-width='2'/>`; break;
    case "inhibit": body = `<path d='M20 2 L37 12 L37 34 L20 44 L3 34 L3 12 Z' ${s}/>`; break;
    case "kofn": body = `<path d='${P_OR}' ${s}/><text x='20' y='35' font-family='sans-serif' font-size='10' font-weight='600' text-anchor='middle' fill='${INK}'>${k ?? 2}/${n ?? 3}</text>`; break;
    default: body = `<path d='${P_OR}' ${s}/>`;
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 46' width='40' height='46'>${body}</svg>`;
  return "data:image/svg+xml," + svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/"/g, "'");
}

// ---------------- 確率 ----------------

/** 事象の確率。基本事象の p がそろっていなければ null。事象は互いに独立とみなす */
export function probability(n: DNode): number | null {
  if (!n.children.length) {
    const p = Number(ftaOf(n.el).p);
    return n.el.fta?.p !== undefined && Number.isFinite(p) && p >= 0 && p <= 1 ? p : null;
  }
  const ps = n.children.map(probability);
  if (ps.some((p) => p === null)) return null;
  const q = ps as number[];
  switch (gateOf(n.el)) {
    case "and": case "inhibit": case "pand":
      return q.reduce((a, p) => a * p, 1);
    case "xor":
      return q.reduce((s, p, i) => s + p * q.reduce((a, r, j) => (j === i ? a : a * (1 - r)), 1), 0);
    case "kofn": {
      const k = kOf(n.el, q.length);
      // dp[j] = ちょうど j 個起きる確率
      let dp = [1];
      for (const p of q) {
        const nx = new Array(dp.length + 1).fill(0);
        dp.forEach((v, j) => { nx[j] += v * (1 - p); nx[j + 1] += v * p; });
        dp = nx;
      }
      return dp.slice(k).reduce((a, b) => a + b, 0);
    }
    default:
      return 1 - q.reduce((a, p) => a * (1 - p), 1);
  }
}

export function kOf(el: El, n: number): number {
  const k = Math.round(Number(ftaOf(el).k ?? 2));
  return Math.max(1, Math.min(n || 1, Number.isFinite(k) ? k : 2));
}

export function fmtP(p: number): string {
  if (p === 0) return "0";
  if (p >= 0.001) return String(Number(p.toPrecision(3)));
  return p.toExponential(2).replace("e-", "E-");
}

// ---------------- 最小カットセット ----------------

const MAX_SETS = 5000;

/**
 * 頂上事象の最小カットセット（基本事象の組）。同じ文字の基本事象は同じ事象として扱う（繰り返し事象）。
 * XOR は OR として扱う（近似）。多すぎるときは truncated。
 */
export function cutSets(root: DNode): { sets: string[][]; truncated: boolean } {
  let truncated = false;
  const key = (n: DNode) => String(n.el.text ?? n.id).replace(/\s+/g, " ").trim() || n.id;
  const min = (sets: string[][]): string[][] => {
    const uniq = new Map<string, string[]>();
    for (const s of sets) {
      const t = [...new Set(s)].sort();
      uniq.set(t.join("\u0000"), t);
    }
    const list = [...uniq.values()].sort((a, b) => a.length - b.length);
    const out: string[][] = [];
    for (const s of list) {
      if (out.some((o) => o.every((x) => s.includes(x)))) continue;
      out.push(s);
    }
    if (out.length > MAX_SETS) { truncated = true; return out.slice(0, MAX_SETS); }
    return out;
  };
  const and = (parts: string[][][]): string[][] => {
    let acc: string[][] = [[]];
    for (const p of parts) {
      const nx: string[][] = [];
      for (const a of acc) for (const b of p) {
        nx.push([...a, ...b]);
        if (nx.length > MAX_SETS * 4) { truncated = true; break; }
      }
      acc = min(nx);
    }
    return acc;
  };
  const combos = <T,>(xs: T[], k: number): T[][] => {
    if (k === 0) return [[]];
    if (xs.length < k) return [];
    const [h, ...t] = xs;
    return [...combos(t, k - 1).map((c) => [h, ...c]), ...combos(t, k)];
  };
  const rec = (n: DNode): string[][] => {
    if (!n.children.length) return [[key(n)]];
    const parts = n.children.map(rec);
    switch (gateOf(n.el)) {
      case "and": case "inhibit": case "pand":
        return and(parts);
      case "kofn": {
        const k = kOf(n.el, parts.length);
        if (combos(parts, k).length > 2000) { truncated = true; return min(parts.flat()); }
        return min(combos(parts, k).flatMap((c) => and(c)));
      }
      default:
        return min(parts.flat());
    }
  };
  return { sets: rec(root), truncated };
}

// ---------------- 配置 ----------------
//
// 1. 行: 深さごとに行の上端をそろえる（縦積みの基本事象は除く）。
// 2. 横: 部分木を「占める矩形の集まり」で表し、隣の部分木とは縦に重なる所だけ離す（輪郭で詰める）。
//    浅い部分木は、深い隣の部分木の下の空いた所まで寄る。
// 3. 縦積み: 子がすべて基本事象（3 つ以上）なら、ゲートの下の縦線の左右に 2 列で積む（横幅を半分以下にする）。

type Rect = { x0: number; x1: number; y0: number; y1: number };

const STACK_GAP = 14; // 縦積みの事象どうしの上下の間
const STACK_OFF = 18; // 縦線から事象までの横の間
const LABEL_H = 16; // p = … の行の高さ

interface Info {
  rects: Rect[]; // この部分木が占める所（x はこのノードの中心から、y は絶対）
  off: number[]; // 子の中心の x（このノードの中心から）
  stack: boolean;
  gy: number; // ゲートの上端
  qw: number; // Q = … の幅
}

function walk(n: DNode, fn: (n: DNode) => void) {
  fn(n);
  for (const c of n.children) walk(c, fn);
}

function hasP(n: DNode) {
  const p = ftaOf(n.el).p;
  return p !== undefined && Number.isFinite(Number(p));
}

function stroke(pts: [number, number][], width = 2): Omit<El, "id"> {
  const x = Math.min(...pts.map((p) => p[0])), y = Math.min(...pts.map((p) => p[1]));
  const r = (v: number) => Math.round(v * 10) / 10;
  return { type: "stroke", x: r(x), y: r(y), points: pts.flatMap((p) => [r(p[0] - x), r(p[1] - y)]), color: "ink", width };
}

const shift = (rs: Rect[], dx: number): Rect[] => rs.map((r) => ({ ...r, x0: r.x0 + dx, x1: r.x1 + dx }));

/** right を left の右に置くときの、最小のずらし量（縦に重なる矩形どうしを gap 以上離す） */
function separation(left: Rect[], right: Rect[], gap: number): number | null {
  let need: number | null = null;
  for (const a of left) for (const b of right) {
    if (a.y0 >= b.y1 || b.y0 >= a.y1) continue;
    const d = a.x1 + gap - b.x0;
    if (need === null || d > need) need = d;
  }
  return need;
}

function qText(n: DNode): string | null {
  const q = probability(n);
  return q === null ? null : `Q = ${fmtP(q)}`;
}

export const fta: DiagramKind = {
  id: "fta",
  label: "故障の木（FTA）",
  defaults: { auto: true, stack: true },

  size(n) {
    const role = roleOf(n);
    if (role === "basic" || role === "undev") {
      const f = fitShape(n.el.text ?? "", n.el.size, 112, { w: 40, h: 24 });
      const k = role === "basic" ? 1.3 : 1.7;
      return { w: Math.ceil(Math.max(role === "basic" ? 92 : 104, f.w * k)), h: Math.ceil(Math.max(role === "basic" ? 56 : 68, f.h * k)) };
    }
    return fitShape(n.el.text ?? "", n.el.size, role === "top" ? 200 : 140, { w: role === "top" ? 140 : 100, h: 48 });
  },

  layout(root, opts): LayoutResult {
    const compact = opts.stack !== false; // stack: false なら縦積みしない（すべて横に並べる）
    const isStack = (n: DNode) => compact && n.children.length >= 3 && n.children.every((c) => !c.children.length);
    const stacked = new Set<string>();
    walk(root, (n) => { if (isStack(n)) for (const c of n.children) stacked.add(c.id); });

    // 1. 行（縦積みの事象は行に数えない）
    const rowH: number[] = [];
    walk(root, (n) => {
      if (stacked.has(n.id)) return;
      const h = n.h + (!n.children.length && hasP(n) ? LABEL_H : 0);
      rowH[n.depth] = Math.max(rowH[n.depth] ?? 0, h);
    });
    const rowY: number[] = [root.y];
    for (let d = 1; d < rowH.length; d++) rowY[d] = rowY[d - 1] + (rowH[d - 1] ?? 0) + G_EV + GATE_H + G_BUS + G_CHILD;
    const gateTop = (n: DNode) => n.y + n.h + G_EV;

    // 2. 部分木ごとに、占める所と子の位置を決める
    const info = new Map<string, Info>();
    const build = (n: DNode): Info => {
      if (!stacked.has(n.id)) n.y = Math.round(rowY[n.depth] ?? n.y);
      const own: Rect[] = [{ x0: -n.w / 2, x1: n.w / 2, y0: n.y, y1: n.y + n.h }];
      const inf: Info = { rects: own, off: [], stack: false, gy: gateTop(n), qw: 0 };
      info.set(n.id, inf);
      if (!n.children.length) {
        if (hasP(n)) own.push({ x0: -n.w / 2, x1: n.w / 2, y0: n.y + n.h, y1: n.y + n.h + LABEL_H });
        return inf;
      }
      const gy = inf.gy;
      const q = qText(n);
      inf.qw = q ? wrapText(q, 14, 999).width + 10 : 0;
      own.push({ x0: -GATE_W / 2, x1: GATE_W / 2 + inf.qw, y0: n.y + n.h, y1: gy + GATE_H });

      if (isStack(n)) {
        // 縦線の左右に 2 列。数が奇数なら最後の 1 つは縦線の真下
        inf.stack = true;
        let y = gy + GATE_H + G_CHILD;
        const kids = n.children;
        for (let i = 0; i < kids.length; i += 2) {
          const pair = kids.slice(i, i + 2);
          const alone = pair.length === 1;
          const rowHgt = Math.max(...pair.map((c) => c.h + (hasP(c) ? LABEL_H : 0)));
          pair.forEach((c, j) => {
            c.y = Math.round(y);
            const dx = alone ? 0 : j === 0 ? -(STACK_OFF + c.w / 2) : STACK_OFF + c.w / 2;
            inf.off.push(dx);
            own.push({ x0: dx - c.w / 2, x1: dx + c.w / 2, y0: c.y, y1: c.y + c.h + (hasP(c) ? LABEL_H : 0) });
            info.set(c.id, { rects: [], off: [], stack: false, gy: 0, qw: 0 });
          });
          y += rowHgt + STACK_GAP;
        }
        own.push({ x0: -2, x1: 2, y0: gy + GATE_H, y1: y });
        return inf;
      }

      const subs = n.children.map(build);
      let acc: Rect[] = [];
      let prev = -Infinity;
      n.children.forEach((c, i) => {
        let dx = 0;
        if (i > 0) {
          const need = separation(acc, subs[i].rects, HGAP);
          dx = Math.max(need ?? -Infinity, prev + (n.children[i - 1].w + c.w) / 2 + HGAP / 2);
        }
        inf.off.push(dx);
        acc = acc.concat(shift(subs[i].rects, dx));
        prev = dx;
      });
      const center = (inf.off[0] + inf.off[inf.off.length - 1]) / 2;
      inf.off = inf.off.map((o) => o - center);
      const childTop = Math.min(...n.children.map((c) => c.y));
      own.push({ x0: Math.min(...inf.off, 0) - 1, x1: Math.max(...inf.off, 0) + 1, y0: gy + GATE_H, y1: childTop });
      inf.rects = own.concat(shift(acc, -center));
      return inf;
    };
    build(root);

    // 3. 絶対位置（ルートの中心は動かさない）
    const place = (n: DNode, cx: number) => {
      n.x = Math.round(cx - n.w / 2);
      const inf = info.get(n.id)!;
      n.children.forEach((c, i) => place(c, cx + inf.off[i]));
    };
    place(root, root.x + root.w / 2);

    const boxes = new Map<string, Box>();
    const patch = new Map<string, Partial<El>>();
    const gen: GenSpec[] = [];
    walk(root, (n) => {
      boxes.set(n.id, { x: n.x, y: n.y, w: n.w, h: n.h });
      // 役割（事象の種類）が変わったら形と色を合わせる。人が変えた色は、役割が変わるまで残す
      const role = roleOf(n);
      const f = ftaOf(n.el);
      if (f.r !== role) patch.set(n.id, { ...STYLE[role], fta: { ...f, r: role } });

      const cx = n.x + n.w / 2;
      if (!n.children.length) {
        if (hasP(n)) {
          gen.push({ key: `p:${n.id}`, el: { type: "text", x: n.x, y: n.y + n.h + 1, wrap: n.w, textAlign: "center", size: "small", color: "#6b6960", text: `p = ${fmtP(Number(f.p))}` } });
        }
        return;
      }
      const inf = info.get(n.id)!;
      const gy = inf.gy;
      const gb = gy + GATE_H - 3;
      gen.push({ key: `i:${n.id}`, el: stroke([[cx, n.y + n.h], [cx, gy + 4]]) });
      gen.push({ key: `g:${n.id}`, el: { type: "image", x: Math.round(cx - GATE_W / 2), y: Math.round(gy), w: GATE_W, h: GATE_H, src: gateSvg(gateOf(n.el), kOf(n.el, n.children.length), n.children.length) } });
      // 線は 2 点ずつのペン線にする（3 点以上は滑らかな曲線になるため）
      if (inf.stack) {
        const last = n.children[n.children.length - 1];
        const alone = n.children.length % 2 === 1;
        const end = alone ? last.y : Math.max(...n.children.map((c) => c.y + c.h / 2));
        gen.push({ key: `o:${n.id}`, el: stroke([[cx, gb], [cx, end]]) });
        n.children.forEach((c, i) => {
          if (alone && i === n.children.length - 1) return;
          const left = c.x + c.w / 2 < cx;
          const my = c.y + c.h / 2;
          gen.push({ key: c.id, el: stroke([[cx, my], [left ? c.x + c.w : c.x, my]]) });
        });
      } else {
        const bus = gy + GATE_H + G_BUS;
        const xs = n.children.map((c) => c.x + c.w / 2);
        gen.push({ key: `o:${n.id}`, el: stroke([[cx, gb], [cx, bus]]) });
        if (Math.max(...xs, cx) - Math.min(...xs, cx) > 0.5) gen.push({ key: `b:${n.id}`, el: stroke([[Math.min(...xs, cx), bus], [Math.max(...xs, cx), bus]]) });
        n.children.forEach((c, i) => gen.push({ key: c.id, el: stroke([[xs[i], bus], [xs[i], c.y]]) }));
      }
      const q = qText(n);
      if (q) gen.push({ key: `q:${n.id}`, el: { type: "text", x: Math.round(cx + GATE_W / 2 + 4), y: Math.round(gy + 14), size: "small", color: "#6b6960", text: q } });
    });
    return { boxes, gen, patch };
  },

  nodeStyle(depth) {
    if (depth === 0) return { type: "shape", ...STYLE.top, fta: { r: "top" } };
    return { type: "shape", ...STYLE.basic, fta: { r: "basic" } };
  },

  parseItem(raw) {
    const fta: Record<string, any> = {};
    const tokens: string[] = [];
    let text = raw.replace(/[\[［(（]([^\]］)）]*)[\]］)）]/g, (m, inner: string) => {
      const t = inner.trim();
      if (isToken(t)) { tokens.push(t); return " "; }
      return m;
    });
    text = text.replace(/(^|\s)(p\s*[=:＝]\s*[0-9.eE+-]+)(?=\s|$)/g, (_m, a, t) => { tokens.push(t); return a; });
    for (const t of tokens) {
      const low = t.toLowerCase();
      const gate = GATE_WORDS[low];
      const kn = /^(\d+)\s*\/\s*(\d+|n)$/.exec(low) ?? /^(\d+)\s*oo\s*(\d+)$/.exec(low);
      const pm = /^p\s*[=:＝]\s*([0-9.eE+-]+)$/.exec(t);
      if (gate) fta.gate = gate;
      else if (kn) { fta.gate = "kofn"; fta.k = Number(kn[1]); }
      else if (pm && Number.isFinite(Number(pm[1]))) fta.p = Number(pm[1]);
      else if (["未展開", "undeveloped", "undev"].includes(low)) fta.t = "undev";
      else if (["基本", "basic"].includes(low)) fta.t = "basic";
    }
    return { text: text.replace(/\s+/g, " ").trim(), props: Object.keys(fta).length ? { fta } : {} };
  },

  itemText(el) {
    const f = ftaOf(el);
    const tags: string[] = [];
    if (f.gate) tags.push(f.gate === "kofn" ? `${f.k ?? 2}/n` : GATES.find((g) => g.id === f.gate)?.label ?? f.gate);
    if (f.t === "undev") tags.push("未展開");
    if (f.p !== undefined) tags.push(`p=${f.p}`);
    return String(el.text ?? "") + tags.map((t) => ` [${t}]`).join("");
  },
};

const GATE_WORDS: Record<string, Gate> = {
  or: "or", and: "and", xor: "xor", inhibit: "inhibit", inh: "inhibit", "禁止": "inhibit", pand: "pand",
};

function isToken(t: string): boolean {
  const low = t.toLowerCase();
  return !!GATE_WORDS[low] || /^\d+\s*\/\s*(\d+|n)$/.test(low) || /^\d+\s*oo\s*\d+$/.test(low) || /^p\s*[=:＝]\s*[0-9.eE+-]+$/.test(t) || ["未展開", "undeveloped", "undev", "基本", "basic"].includes(low);
}
