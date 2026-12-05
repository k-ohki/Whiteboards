// 物理（d3-force）による仕上げ
//
// - 乱数の種を固定し、画面に出さずに決まった回数だけ回す。同じ入力なら毎回同じ結果になる
//   （Undo・エージェントの version・テストで差分を出さないため）。
// - d3-force の衝突判定は円なので、矩形どうしの重なりを押し戻す力を足す。

import { forceSimulation, forceLink, forceManyBody, Force, SimulationNodeDatum } from "d3-force";

export interface SimNode extends SimulationNodeDatum {
  id: string;
  w: number;
  h: number;
  /** x, y は中心 */
}

export interface SimLink {
  source: string;
  target: string;
  distance: number;
}

/** 決まった列の乱数（線形合同法） */
export function lcg(seed = 1): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** 矩形の重なりを押し戻す力。浅い方の軸へ、固定されていない側を動かす */
export function forceRectCollide(pad = 12, strength = 0.9): Force<SimNode, undefined> {
  let nodes: SimNode[] = [];
  const force = () => {
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const ax = a.x! + a.vx!, ay = a.y! + a.vy!, bx = b.x! + b.vx!, by = b.y! + b.vy!;
        const ox = (a.w + b.w) / 2 + pad - Math.abs(ax - bx);
        const oy = (a.h + b.h) / 2 + pad - Math.abs(ay - by);
        if (ox <= 0 || oy <= 0) continue;
        const af = a.fx != null, bf = b.fx != null;
        if (af && bf) continue;
        const ka = af ? 0 : bf ? 1 : 0.5, kb = 1 - ka;
        if (ox < oy) {
          const s = (ax < bx ? -1 : ax > bx ? 1 : i < j ? -1 : 1) * ox * strength;
          a.vx! += s * ka;
          b.vx! -= s * kb;
        } else {
          const s = (ay < by ? -1 : ay > by ? 1 : i < j ? -1 : 1) * oy * strength;
          a.vy! += s * ka;
          b.vy! -= s * kb;
        }
      }
    }
  };
  force.initialize = (ns: SimNode[]) => { nodes = ns; };
  return force as Force<SimNode, undefined>;
}

/** 物理で緩める。nodes の x, y（中心）を書き換える */
export function relax(nodes: SimNode[], links: SimLink[], opt: { ticks: number; alpha?: number; charge?: number }): void {
  const sim = forceSimulation<SimNode>(nodes)
    .randomSource(lcg(1))
    .alpha(opt.alpha ?? 1)
    .velocityDecay(0.45)
    .force("link", forceLink<SimNode, any>(links.map((l) => ({ ...l }))).id((d) => d.id).distance((l: any) => l.distance).strength(0.6))
    .force("charge", forceManyBody<SimNode>().strength(opt.charge ?? -500).distanceMax(700))
    .force("collide", forceRectCollide(14))
    .stop();
  sim.tick(opt.ticks);
  // 最後に重なりだけをもう少し解く
  sim.force("link", null).force("charge", null).alpha(0.2);
  sim.tick(Math.ceil(opt.ticks / 5));
}
