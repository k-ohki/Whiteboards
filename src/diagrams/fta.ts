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
import { fitShape } from "./measure";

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
const HGAP = 28; // 隣の部分木との間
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

function walk(n: DNode, fn: (n: DNode) => void) {
  fn(n);
  for (const c of n.children) walk(c, fn);
}

/** 部分木の幅（th に入れる） */
function measure(n: DNode) {
  for (const c of n.children) measure(c);
  const block = n.children.reduce((s, c) => s + c.th, 0) + HGAP * Math.max(0, n.children.length - 1);
  n.th = Math.max(n.w, block);
}

function stroke(pts: [number, number][], width = 2): Omit<El, "id"> {
  const x = Math.min(...pts.map((p) => p[0])), y = Math.min(...pts.map((p) => p[1]));
  const r = (v: number) => Math.round(v * 10) / 10;
  return { type: "stroke", x: r(x), y: r(y), points: pts.flatMap((p) => [r(p[0] - x), r(p[1] - y)]), color: "ink", width };
}

export const fta: DiagramKind = {
  id: "fta",
  label: "故障の木（FTA）",
  defaults: { auto: true },

  size(n) {
    const role = roleOf(n);
    if (role === "basic" || role === "undev") {
      const f = fitShape(n.el.text ?? "", n.el.size, 120, { w: 40, h: 24 });
      const k = role === "basic" ? 1.42 : 1.9;
      return { w: Math.ceil(Math.max(role === "basic" ? 104 : 120, f.w * k)), h: Math.ceil(Math.max(role === "basic" ? 64 : 76, f.h * k)) };
    }
    return fitShape(n.el.text ?? "", n.el.size, role === "top" ? 240 : 200, { w: role === "top" ? 150 : 120, h: 52 });
  },

  layout(root): LayoutResult {
    measure(root);
    // 深さごとに行をそろえる
    const rowH: number[] = [];
    walk(root, (n) => { rowH[n.depth] = Math.max(rowH[n.depth] ?? 0, n.h); });
    const rowY: number[] = [root.y];
    for (let d = 1; d < rowH.length; d++) rowY[d] = rowY[d - 1] + rowH[d - 1] + G_EV + GATE_H + G_BUS + G_CHILD;
    const place = (n: DNode, left: number) => {
      const cx = left + n.th / 2;
      n.x = Math.round(cx - n.w / 2);
      n.y = Math.round(rowY[n.depth]);
      const block = n.children.reduce((s, c) => s + c.th, 0) + HGAP * Math.max(0, n.children.length - 1);
      let x = left + (n.th - block) / 2;
      for (const c of n.children) {
        place(c, x);
        x += c.th + HGAP;
      }
    };
    const rcx = root.x + root.w / 2;
    place(root, rcx - root.th / 2);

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
        if (f.p !== undefined && Number.isFinite(Number(f.p))) {
          gen.push({ key: `p:${n.id}`, el: { type: "text", x: n.x - 20, y: n.y + n.h + 2, wrap: n.w + 40, textAlign: "center", size: "small", color: "#6b6960", text: `p = ${fmtP(Number(f.p))}` } });
        }
        return;
      }
      const gy = rowY[n.depth] + rowH[n.depth] + G_EV;
      const bus = gy + GATE_H + G_BUS;
      const g = gateOf(n.el);
      gen.push({ key: `i:${n.id}`, el: stroke([[cx, n.y + n.h], [cx, gy + 4]]) });
      gen.push({ key: `g:${n.id}`, el: { type: "image", x: Math.round(cx - GATE_W / 2), y: Math.round(gy), w: GATE_W, h: GATE_H, src: gateSvg(g, kOf(n.el, n.children.length), n.children.length) } });
      // 線は 2 点ずつのペン線にする（3 点以上は滑らかな曲線になるため）
      const xs = n.children.map((c) => c.x + c.w / 2);
      gen.push({ key: `o:${n.id}`, el: stroke([[cx, gy + GATE_H - 3], [cx, bus]]) });
      if (Math.max(...xs, cx) - Math.min(...xs, cx) > 0.5) gen.push({ key: `b:${n.id}`, el: stroke([[Math.min(...xs, cx), bus], [Math.max(...xs, cx), bus]]) });
      n.children.forEach((c, i) => gen.push({ key: c.id, el: stroke([[xs[i], bus], [xs[i], c.y]]) }));
      const q = probability(n);
      if (q !== null) {
        gen.push({ key: `q:${n.id}`, el: { type: "text", x: Math.round(cx + GATE_W / 2 + 6), y: Math.round(gy + 14), size: "small", color: "#6b6960", text: `Q = ${fmtP(q)}` } });
      }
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
