// ノードの文字を測って、ブロックの大きさを決める（canvas の measureText を使う。DOM の描画を待たない）

import { textSize } from "../theme";

const FAMILY = `ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif`;
const LINE = 1.35; // .shape-text の line-height
const CJK = /[　-鿿가-힯＀-￯]/;

let ctx: CanvasRenderingContext2D | null = null;

function textWidth(s: string, fs: number): number {
  if (!ctx) ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return s.length * fs * 0.6;
  ctx.font = `${fs}px ${FAMILY}`;
  return ctx.measureText(s).width;
}

/** インライン記法を外した、表示される文字 */
export function plainText(t: string): string {
  return t
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*\*|\*\*|\*|`/g, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "• ");
}

/** 折り返した行数と一番長い行の幅 */
export function wrapText(text: string, fs: number, maxW: number): { lines: number; width: number } {
  let lines = 0, width = 0;
  for (const para of plainText(text).split("\n")) {
    // 和文は 1 文字ずつ、欧文は単語ごとに区切る
    const tokens: string[] = [];
    for (const tok of para.split(/(\s+)/)) {
      if (!tok) continue;
      if (CJK.test(tok)) tokens.push(...tok.match(/[　-鿿가-힯＀-￯]|[^　-鿿가-힯＀-￯]+/g)!);
      else tokens.push(tok);
    }
    let cur = 0;
    lines++;
    for (const tok of tokens) {
      const w = textWidth(tok, fs);
      if (cur + w <= maxW || cur === 0) {
        if (w > maxW && cur === 0) {
          // 1 語が長すぎるときは文字で割る
          lines += Math.ceil(w / maxW) - 1;
          cur = w % maxW;
          width = maxW;
          continue;
        }
        cur += w;
      } else {
        width = Math.max(width, cur);
        if (/^\s+$/.test(tok)) { cur = 0; lines++; continue; }
        lines++;
        cur = w;
      }
    }
    width = Math.max(width, cur);
  }
  return { lines: Math.max(1, lines), width };
}

/** ブロック（shape）の文字が入る大きさ。textInset の既定（左右 12、上 8・下 8）に余白を足す */
export function fitShape(text: string, size: unknown, maxText: number, min: { w: number; h: number }): { w: number; h: number } {
  const fs = textSize(size, 15);
  const { lines, width } = wrapText(text || " ", fs, maxText);
  const w = Math.ceil(Math.max(min.w, width + 24 + 12));
  const h = Math.ceil(Math.max(min.h, lines * fs * LINE + 16 + 10));
  return { w, h };
}
