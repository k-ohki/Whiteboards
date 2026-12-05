// アウトライン（インデント付きの Markdown リスト）と木の相互変換

export interface OTree {
  text: string;
  children: OTree[];
}

/**
 * 行頭の字下げと記号（- * + 1. #）から木を作る。
 * 見出し（#）はリストより上の階層。最上位が複数あれば、fallback を題にしたルートでまとめる。
 */
export function parseOutline(src: string, fallback = "中心テーマ"): OTree | null {
  const items: { level: number; text: string }[] = [];
  for (const raw of src.replace(/\r/g, "").split("\n")) {
    if (!raw.trim()) continue;
    const line = raw.replace(/\t/g, "    ");
    const indent = line.length - line.trimStart().length;
    let t = line.trim();
    let level: number;
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      level = h[1].length - 7; // 見出しはどの字下げより上
      t = h[2];
    } else {
      const bullet = /^(?:[-*+]|\d+[.)])\s+/.test(t);
      // 記号のない行は、同じ字下げの箇条書きより 1 つ上（「題\n- 項目」の形）
      level = bullet ? indent : indent - 0.5;
      t = t.replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s+/, "");
    }
    t = t.trim();
    if (t) items.push({ level, text: t });
  }
  if (!items.length) return null;
  const roots: OTree[] = [];
  const stack: { level: number; node: OTree }[] = [];
  for (const it of items) {
    const node: OTree = { text: it.text, children: [] };
    while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
    if (stack.length) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
    stack.push({ level: it.level, node });
  }
  return roots.length === 1 ? roots[0] : { text: fallback, children: roots };
}

/** 木を Markdown のリストにする（ルートは 1 行目、子は "- " と 2 字下げ） */
export function toOutline(t: OTree): string {
  const out = [t.text.replace(/\n/g, " ")];
  const rec = (n: OTree, d: number) => {
    out.push(`${"  ".repeat(d)}- ${n.text.replace(/\n/g, " ")}`);
    for (const c of n.children) rec(c, d + 1);
  };
  for (const c of t.children) rec(c, 0);
  return out.join("\n");
}
