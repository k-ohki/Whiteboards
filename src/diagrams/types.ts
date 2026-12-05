// 自動レイアウト図の共通の型
//
// 図の持ち方（Claude Whiteboard との互換のため、すべて普通の要素で、拡張フィールドを足すだけ）:
// - ルート要素:   diagram: {kind, v: 1, dir, edge, mode, auto}
// - ノード要素:   dg: {d: <ルート id>, p: <親 id>, o: <兄弟内の順>, side?: "l"|"r", pin?: [dx, dy]}
// - 生成要素:     dg: {d: <ルート id>, gen: "edge", c: <子の id>}（枝。レイアウトのたびに作り直す）
// Claude 側では diagram / dg は無視され、配置済みの普通の図形・矢印・ペン線として表示される。

import type { El } from "../model";
import type { Box } from "../geometry";

export interface DiagramOpts {
  kind: string;
  v: 1;
  dir?: "right" | "left" | "both";
  edge?: "curve" | "elbow";
  mode?: "tree" | "organic";
  auto?: boolean; // false で自動レイアウトを止める
  stack?: boolean; // 故障の木: 基本事象だけの子を 2 列に縦積みする（既定 true）
}

export interface DNode {
  id: string;
  el: El;
  parent: DNode | null;
  children: DNode[];
  depth: number;
  /** 第 1 階層の祖先（枝の色に使う）。ルートは null */
  branch: DNode | null;
  w: number;
  h: number;
  x: number;
  y: number;
  /** 部分木の高さ（ツリー配置の途中結果） */
  th: number;
  /** 1 = 右、-1 = 左 */
  side: 1 | -1;
}

/** 生成要素の指定。key は対応する子ノードの id */
export interface GenSpec {
  key: string;
  el: Omit<El, "id">;
}

export interface LayoutResult {
  /** ノードの位置と大きさ（左上・幅・高さ） */
  boxes: Map<string, Box>;
  gen: GenSpec[];
  /** ノードの見た目の変更（形など。値 undefined はフィールドを消す） */
  patch?: Map<string, Partial<El>>;
}

export interface DiagramKind {
  id: string;
  label: string;
  defaults: Omit<DiagramOpts, "kind" | "v">;
  /** ノードの大きさを決める（文字から） */
  size(n: DNode): { w: number; h: number };
  /** 配置する。live を渡すと、今の位置から物理で少しだけ緩める（ドラッグ中のプレビュー。fixed は動かさない） */
  layout(root: DNode, opts: DiagramOpts, live?: { fixed: Set<string>; ticks: number }): LayoutResult;
  /** 新しいノードの見た目 */
  nodeStyle(depth: number, branchIndex: number, branchEl: El | null): Partial<El>;
  /** アウトラインの 1 項目の文字から、表示する文字とノードの追加の項目を取り出す（FTA の [AND] など） */
  parseItem?(text: string): { text: string; props: Partial<El> };
  /** アウトラインに書き出すときの 1 項目の文字 */
  itemText?(el: El): string;
}
