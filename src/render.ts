// ボードの描画。要素ごとに DOM ノードを持ち、変わったところだけ作り直す
// （埋め込み iframe が再読み込みされないように）。

import { Board, El, pageOf, resolveSrc, Pt } from "./model";
import { Box, shapePath, textInset, routeArrow, asSide, End, midOfPolyline, smoothPath, aabbRotated } from "./geometry";
import { fillColor, sectionFill, inkColor, textSize, readableOn, HEX, FILLS } from "./theme";
import { renderRich, esc, htmlTitle } from "./markdown";
import { sketchSrcdoc, mainTitle } from "./sketch";
import { embedSrcdoc } from "./embed";

const SVGNS = "http://www.w3.org/2000/svg";
export const EMBED_TAB = 26;
export const LINK_W = 320, LINK_H = 56;

interface Node {
  dom: HTMLElement;
  sig: string;
  frameSig?: string;
  iframe?: HTMLIFrameElement;
}

export interface RenderHooks {
  onEmbedSave(id: string, state: unknown): void;
  onEmbedChange(id: string, edits: any[]): boolean;
  onShow(id: string): void;
  onEmbedEscape(id: string): void;
}

export class Renderer {
  nodes = new Map<string, Node>();
  boxes = new Map<string, Box>(); // 回転を含めた外接箱（矢印の経路・選択範囲用）
  raw = new Map<string, Box>(); // 回転前の箱
  sketchH = new Map<string, number>();
  arrowPts = new Map<string, Pt[]>();
  live = new Set<string>(); // 操作中の埋め込み
  playMode = false;
  private boardTimer = 0;

  constructor(public world: HTMLElement, public hooks: RenderHooks, public getBoard: () => Board, public getPage: () => string) {
    window.addEventListener("message", (e) => this.onMessage(e));
  }

  reset() {
    for (const n of this.nodes.values()) n.dom.remove();
    this.nodes.clear();
    this.boxes.clear();
    this.raw.clear();
    this.sketchH.clear();
    this.arrowPts.clear();
    this.live.clear();
  }

  visible(): El[] {
    const b = this.getBoard();
    const page = this.getPage();
    const out: El[] = [];
    for (const id of b.order) {
      const el = b.els.get(id);
      if (el && pageOf(el) === page) out.push(el);
    }
    return out;
  }

  render() {
    const b = this.getBoard();
    const list = this.visible();
    const want = new Map(list.map((e) => [e.id, e.type]));
    for (const [id, n] of this.nodes) {
      // 消えた要素と、同じ id で種類が変わった要素（消してすぐ同じ id で作った場合）は作り直す
      if (!want.has(id) || !n.dom.classList.contains(`el-${want.get(id)}`)) {
        n.dom.remove();
        this.nodes.delete(id);
      }
    }
    // 1. 矢印・投票以外を作る／更新
    for (const el of list) {
      if (el.type === "arrow") continue;
      if (el.type === "sticker" && !hasPlace(el)) continue;
      this.upsert(b, el);
    }
    // 2. 矢印のノード
    for (const el of list) if (el.type === "arrow") this.ensureArrowNode(el);
    // 3. 重なり順
    let cursor = this.world.firstChild;
    for (const el of list) {
      const n = this.nodes.get(el.id);
      if (!n) continue;
      if (n.dom === cursor) {
        cursor = cursor.nextSibling;
      } else {
        this.world.insertBefore(n.dom, cursor);
      }
    }
    // 4. 寸法を測る
    this.boxes.clear();
    this.raw.clear();
    for (const el of list) {
      if (el.type === "arrow") continue;
      const n = this.nodes.get(el.id);
      if (!n) continue;
      const rb = this.measure(el, n);
      this.raw.set(el.id, rb);
      this.boxes.set(el.id, aabbRotated(rb, rotationOf(el)));
    }
    // 5. 矢印の経路
    this.arrowPts.clear();
    for (const el of list) if (el.type === "arrow") this.drawArrow(el);
    // 6. 投票（場所のない face ステッカー）
    this.drawVotes(list);
    this.scheduleBoardRead();
  }

  boxOf(id: string): Box | null {
    const b = this.boxes.get(id);
    if (b) return b;
    const pts = this.arrowPts.get(id);
    if (pts && pts.length) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    return null;
  }

  // ---------- 要素ごとの描画 ----------

  private upsert(b: Board, el: El) {
    let n = this.nodes.get(el.id);
    const { x: _x, y: _y, state: _s, ...rest } = el;
    const sig = JSON.stringify(rest) + (el.type === "image" ? "|" + (resolveSrc(b, el.src) ?? "").length : "");
    if (!n) {
      const dom = document.createElement("div");
      dom.className = `el el-${el.type}`;
      dom.dataset.id = el.id;
      n = { dom, sig: "" };
      this.nodes.set(el.id, n);
    }
    const st = n.dom.style;
    st.left = `${el.x ?? 0}px`;
    st.top = `${el.y ?? 0}px`;
    n.dom.classList.toggle("locked", !!el.locked);
    n.dom.classList.toggle("live", this.live.has(el.id) || this.playMode);
    if (n.sig !== sig) {
      n.sig = sig;
      this.build(b, el, n);
    }
    const rot = rotationOf(el);
    if (rot) {
      st.transform = `rotate(${rot}deg)`;
      if (el.type === "stroke") {
        const ds = n.dom.dataset;
        st.transformOrigin = `${Number(ds.bx) + Number(ds.bw) / 2}px ${Number(ds.by) + Number(ds.bh) / 2}px`;
      } else st.transformOrigin = "50% 50%";
    } else if (st.transform) st.transform = "";
  }

  /** 回転前の箱 */
  rawBox(id: string): Box | null {
    return this.raw.get(id) ?? null;
  }

  private build(b: Board, el: El, n: Node) {
    const d = n.dom;
    const st = d.style;
    switch (el.type) {
      case "shape": {
        const w = num(el.w, 160), h = num(el.h, 80);
        st.width = `${w}px`;
        st.height = `${h}px`;
        const kind = String(el.kind ?? "rounded");
        const hollow = !!el.hollow;
        const fill = hollow ? "none" : fillColor(el.color, "green");
        const stroke = el.stroke ? inkColor(el.stroke) : hollow ? inkColor("ink") : "none";
        const sw = el.stroke || hollow ? 2 : 0;
        const ins = textInset(kind, w, h);
        const fs = textSize(el.size, 15);
        const textColor = !hollow && HEX.test(String(el.color)) ? readableOn(String(el.color)) : "#26251F";
        const align = el.textAlign === "left" || el.textAlign === "right" ? el.textAlign : "center";
        const kindPath = shapePath(kind, w, h);
        d.innerHTML =
          `<svg class="shape-svg" width="${w}" height="${h}" viewBox="${-sw} ${-sw} ${w + sw * 2} ${h + sw * 2}" style="left:${-sw}px;top:${-sw}px;width:${w + sw * 2}px;height:${h + sw * 2}px">` +
          `<path d="${kindPath}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/></svg>` +
          `<div class="shape-text rich" style="left:${ins.x}px;top:${ins.y}px;width:${ins.w}px;height:${ins.h}px;font-size:${fs}px;color:${textColor};text-align:${align};justify-content:${align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center"}"><div>${renderRich(el.text ?? "")}</div></div>`;
        break;
      }
      case "note": {
        const w = num(el.w, 200), h = num(el.h, 200);
        st.width = `${w}px`;
        st.height = `${h}px`;
        st.background = fillColor(el.color, "yellow");
        st.fontSize = `${textSize(el.size, 18)}px`;
        d.innerHTML = `<div class="note-text rich">${renderRich(el.text ?? "")}</div>`;
        break;
      }
      case "container": {
        const w = num(el.w, 400), h = num(el.h, 300);
        st.width = `${w}px`;
        st.height = `${h}px`;
        st.background = sectionFill(el.color);
        d.innerHTML = `<div class="section-title" style="max-width:${w}px">${esc(String(el.text ?? ""))}</div>`;
        break;
      }
      case "text": {
        const fs = textSize(el.size, 16);
        const wrap = num(el.wrap ?? el.w, 0);
        st.width = wrap > 0 ? `${wrap}px` : "";
        st.whiteSpace = wrap > 0 ? "pre-wrap" : "pre";
        st.fontSize = `${fs}px`;
        st.lineHeight = "1.5";
        st.color = inkColor(el.color);
        st.textAlign = el.textAlign === "center" || el.textAlign === "right" ? el.textAlign : "left";
        st.fontWeight = el.size === "title" || el.size === "huge" ? "700" : el.size === "large" ? "600" : "";
        d.classList.toggle("placeholder", !el.text && !!el.placeholder);
        d.innerHTML = el.text ? `<div class="rich">${renderRich(el.text)}</div>` : `<div class="rich ph">${esc(String(el.placeholder ?? " "))}</div>`;
        break;
      }
      case "stroke": {
        const pts: number[] = Array.isArray(el.points) ? el.points.map(Number) : [];
        const w = num(el.width, 3);
        const svg = document.createElementNS(SVGNS, "svg");
        svg.setAttribute("class", "free-svg");
        const path = document.createElementNS(SVGNS, "path");
        path.setAttribute("d", smoothPath(pts));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", inkColor(el.color));
        path.setAttribute("stroke-width", String(w));
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        const hit = path.cloneNode() as SVGPathElement;
        hit.setAttribute("class", "hit");
        hit.setAttribute("stroke", "transparent");
        hit.setAttribute("stroke-width", String(Math.max(14, w + 10)));
        svg.append(path, hit);
        d.replaceChildren(svg);
        // 当たり判定と測定のための箱
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (let i = 0; i + 1 < pts.length; i += 2) {
          x1 = Math.min(x1, pts[i]); y1 = Math.min(y1, pts[i + 1]);
          x2 = Math.max(x2, pts[i]); y2 = Math.max(y2, pts[i + 1]);
        }
        if (!Number.isFinite(x1)) x1 = y1 = x2 = y2 = 0;
        d.dataset.bx = String(x1 - w / 2);
        d.dataset.by = String(y1 - w / 2);
        d.dataset.bw = String(x2 - x1 + w);
        d.dataset.bh = String(y2 - y1 + w);
        st.width = "0px";
        st.height = "0px";
        break;
      }
      case "image": {
        const w = num(el.w, 320);
        st.width = `${w}px`;
        if (typeof el.sketch === "string") {
          const title = mainTitle(el.sketch);
          const h = this.sketchH.get(el.id) ?? num(el.h, Math.round(w * 0.7));
          st.height = `${h}px`;
          const frameSig = el.sketch + "|" + (el.style ?? "");
          if (n.frameSig !== frameSig || !n.iframe) {
            n.frameSig = frameSig;
            const f = document.createElement("iframe");
            f.className = "sketch-frame";
            // スクリプトは動かさず、同一オリジンにする（高さを測れて、書き出しにも写る）
            f.setAttribute("sandbox", "allow-same-origin");
            f.setAttribute("tabindex", "-1");
            f.srcdoc = sketchSrcdoc(el.sketch, el.style);
            const id = el.id;
            f.addEventListener("load", () => {
              this.measureSketch(id, f);
              setTimeout(() => this.measureSketch(id, f), 300);
            });
            n.iframe = f;
          }
          d.querySelectorAll(":scope > :not(.sketch-title):not(iframe):not(.shield)").forEach((c) => c.remove());
          const cap = child(d, "sketch-title");
          cap.textContent = title;
          placeFrame(d, n.iframe);
        } else {
          const h = num(el.h, 200);
          st.height = `${h}px`;
          const src = resolveSrc(b, el.src);
          if (!src) {
            n.iframe = undefined;
            n.frameSig = undefined;
            d.innerHTML = `<div class="img-missing">画像がファイルに含まれていません<br><small>${esc(String(el.src ?? "").slice(0, 60))}</small></div>`;
          } else {
            const img = document.createElement("img");
            img.draggable = false;
            img.src = src;
            img.alt = "";
            const c = el.crop;
            if (c && typeof c === "object") {
              const z = Math.max(1, num(c.zoom, 1));
              img.style.transform = `scale(${z})`;
              img.style.transformOrigin = `${num(c.x, 0.5) * 100}% ${num(c.y, 0.5) * 100}%`;
              img.style.objectFit = "cover";
            } else {
              img.style.objectFit = el.by === "claude" ? "contain" : "cover";
            }
            d.replaceChildren(img);
            n.iframe = undefined;
            n.frameSig = undefined;
            if (typeof el.href === "string" && /^https?:/.test(el.href)) d.dataset.href = el.href;
          }
        }
        break;
      }
      case "html": {
        const w = num(el.w, 400), h = num(el.h, 300);
        st.width = `${w}px`;
        st.height = `${h}px`;
        const html = String(el.html ?? "");
        const frameSig = html;
        if (n.frameSig !== frameSig || !n.iframe) {
          n.frameSig = frameSig;
          const f = document.createElement("iframe");
          f.className = "embed-frame";
          f.setAttribute("sandbox", "allow-scripts allow-forms");
          f.srcdoc = embedSrcdoc(html, el.state);
          n.iframe = f;
          f.addEventListener("load", () => this.sendBoard(el.id));
        }
        const tab = child(d, "embed-tab");
        tab.textContent = htmlTitle(html) || "埋め込み";
        if (el.board === "read" || el.board === "change") tab.textContent += el.board === "change" ? "  ·  ボードを変更可" : "  ·  ボードを読む";
        placeFrame(d, n.iframe).title = "ダブルクリックで操作";
        break;
      }
      case "link": {
        st.width = `${LINK_W}px`;
        st.height = `${LINK_H}px`;
        const href = String(el.href ?? "");
        let host = "";
        try { host = new URL(href).host; } catch {}
        const icon = ({ slides: "▭", motion: "▶", doc: "≡", design: "◆", dashboard: "▦", whiteboard: "◫" } as any)[el.kind] ?? "↗";
        d.innerHTML = `<div class="link-icon">${icon}</div><div class="link-body"><div class="link-title">${esc(String(el.title ?? href))}</div><div class="link-host">${esc(String(el.kind ?? host))}</div></div>`;
        if (/^https?:/.test(href)) d.dataset.href = href;
        break;
      }
      case "table":
        this.buildTable(el, d);
        break;
      case "sticker": {
        const s = num(el.w ?? el.size, 44);
        st.width = `${s}px`;
        st.height = `${s}px`;
        st.fontSize = `${s * 0.62}px`;
        const src = resolveSrc(b, el.src);
        if (src) d.innerHTML = `<img src="${esc(src)}" draggable="false">`;
        else d.textContent = String(el.emoji ?? el.text ?? (el.face ? "🙂" : "★"));
        break;
      }
      default: {
        // 未知の種類も消さずに枠だけ出す
        st.width = `${num(el.w, 120)}px`;
        st.height = `${num(el.h, 60)}px`;
        d.innerHTML = `<div class="unknown">${esc(el.type)}</div>`;
      }
    }
  }

  private buildTable(el: El, d: HTMLElement) {
    const cols = Object.entries((el.cols ?? {}) as Record<string, any>).sort((a, c) => num(a[1]?.at, 0) - num(c[1]?.at, 0));
    const rows = Object.entries((el.rows ?? {}) as Record<string, any>).sort((a, c) => num(a[1]?.at, 0) - num(c[1]?.at, 0));
    const fills = (el.fills ?? {}) as Record<string, Record<string, string>>;
    const heat = el.heat ?? {};
    const fs = textSize(el.size, 15);
    // ヒートマップ: 列（または行）ごとの数値の範囲
    const heatColor = (rid: string, cid: string, v: string): string | null => {
      const byCol = heat.cols?.[cid];
      const byRow = heat.rows?.[rid];
      const color = byCol ?? byRow;
      if (!color) return null;
      const n = parseNum(v);
      if (n === null) return null;
      const vals: number[] = [];
      if (byCol) for (const [, r] of rows.slice(1)) { const x = parseNum(String(r?.[cid] ?? "")); if (x !== null) vals.push(x); }
      else for (const [cid2] of cols) { const x = parseNum(String(el.rows[rid]?.[cid2] ?? "")); if (x !== null) vals.push(x); }
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const t = hi > lo ? (n - lo) / (hi - lo) : 1;
      const base = HEX.test(color) ? color : FILLS[color] ?? FILLS.blue;
      return mix("#FFFFFF", darken(base), 0.12 + t * 0.78);
    };
    const tw = cols.reduce((s, [, c]) => s + num(c?.w, 120), 0);
    let html = `<table style="width:${tw}px;font-size:${fs}px"><colgroup>${cols.map(([, c]) => `<col style="width:${num(c?.w, 120)}px">`).join("")}</colgroup>`;
    rows.forEach(([rid, r], ri) => {
      html += `<tr class="${ri === 0 ? "th" : ""}">`;
      for (const [cid] of cols) {
        const v = String(r?.[cid] ?? "");
        let bg = "";
        let fg = "";
        const f = fills[rid]?.[cid];
        if (f && HEX.test(f)) { bg = f; fg = readableOn(f); }
        else if (f && FILLS[f]) bg = FILLS[f];
        else if (ri > 0) {
          const hc = heatColor(rid, cid, v);
          if (hc) { bg = hc; fg = readableOn(hc); }
        }
        const align = el.textAlign ? `text-align:${el.textAlign};` : "";
        html += `<td data-row="${esc(rid)}" data-col="${esc(cid)}" style="${bg ? `background:${bg};` : ""}${fg ? `color:${fg};` : ""}${align}"><div class="rich">${renderRich(v)}</div></td>`;
      }
      html += "</tr>";
    });
    html += "</table>";
    d.innerHTML = html;
    d.style.width = `${tw}px`;
  }

  private measure(el: El, n: Node): Box {
    const x = num(el.x, 0), y = num(el.y, 0);
    if (el.type === "stroke") {
      const ds = n.dom.dataset;
      return { x: x + Number(ds.bx), y: y + Number(ds.by), w: Number(ds.bw), h: Number(ds.bh) };
    }
    return { x, y, w: n.dom.offsetWidth, h: n.dom.offsetHeight };
  }

  // ---------- 矢印 ----------

  private ensureArrowNode(el: El) {
    let n = this.nodes.get(el.id);
    if (!n) {
      const dom = document.createElement("div");
      dom.className = "el el-arrow";
      dom.dataset.id = el.id;
      n = { dom, sig: "" };
      this.nodes.set(el.id, n);
    }
  }

  endOf(ref: unknown): End | null {
    if (Array.isArray(ref) && ref.length >= 2) return { pt: [Number(ref[0]), Number(ref[1])] };
    if (typeof ref === "string") {
      const box = this.boxes.get(ref);
      if (box) return { box };
    }
    return null;
  }

  private drawArrow(el: El) {
    const n = this.nodes.get(el.id)!;
    const from = this.endOf(el.from), to = this.endOf(el.to);
    if (!from || !to) {
      n.dom.replaceChildren();
      return;
    }
    const pts = routeArrow(from, to, asSide(el.fromSide), asSide(el.toSide), el.bends);
    this.arrowPts.set(el.id, pts);
    const color = inkColor(el.color);
    let heads: [string, string];
    if (Array.isArray(el.heads)) heads = [String(el.heads[0] ?? "none"), String(el.heads[1] ?? "arrow")];
    else if (el.head === "both") heads = ["arrow", "arrow"];
    else if (el.head === "none") heads = ["none", "none"];
    else heads = ["none", "arrow"];

    const sw = num(el.width, 2);
    const d = "M" + pts.map((p) => `${r1(p[0])} ${r1(p[1])}`).join("L");
    let inner = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linejoin="round" ${el.dash ? 'stroke-dasharray="7 6"' : ""}/>`;
    inner += `<path class="hit" d="${d}" fill="none" stroke="transparent" stroke-width="14"/>`;
    inner += head(pts[pts.length - 1], pts[pts.length - 2] ?? pts[0], heads[1], color, sw);
    inner += head(pts[0], pts[1] ?? pts[0], heads[0], color, sw);
    let label = "";
    if (el.label) {
      const [mx, my] = midOfPolyline(pts);
      label = `<div class="arrow-label" style="left:${mx}px;top:${my}px;color:${color}">${esc(String(el.label))}</div>`;
    }
    n.dom.innerHTML = `<svg class="free-svg">${inner}</svg>${label}`;
  }

  private drawVotes(list: El[]) {
    this.world.querySelectorAll(".vote-badge").forEach((v) => v.remove());
    const counts = new Map<string, number>();
    for (const el of list) {
      if (el.type === "sticker" && el.face && !hasPlace(el) && typeof el.on === "string") counts.set(el.on, (counts.get(el.on) ?? 0) + 1);
    }
    for (const [id, c] of counts) {
      const box = this.boxes.get(id);
      if (!box) continue;
      const v = document.createElement("div");
      v.className = "vote-badge";
      v.style.left = `${box.x + box.w - 14}px`;
      v.style.top = `${box.y - 12}px`;
      v.textContent = `● ${c}`;
      this.world.appendChild(v);
    }
  }

  // ---------- iframe とのやりとり ----------

  private frameOwner(src: MessageEventSource | null): string | null {
    if (!src) return null;
    for (const [id, n] of this.nodes) if (n.iframe && n.iframe.contentWindow === src) return id;
    return null;
  }

  private onMessage(e: MessageEvent) {
    const m = e.data;
    if (!m || m.__wb !== 1) return;
    const id = this.frameOwner(e.source);
    if (!id) return;
    const el = this.getBoard().els.get(id);
    if (!el) return;
    if (m.t === "size" && el.type === "image") {
      const h = Math.max(40, Math.min(4000, Number(m.h) || 0));
      if (Math.abs((this.sketchH.get(id) ?? 0) - h) > 1) {
        this.sketchH.set(id, h);
        const n = this.nodes.get(id);
        if (n) n.dom.style.height = `${h}px`;
        this.render();
        document.dispatchEvent(new CustomEvent("wb:layout"));
      }
    } else if (m.t === "save" && el.type === "html") {
      this.hooks.onEmbedSave(id, m.state);
    } else if (m.t === "change" && el.type === "html") {
      const ok = el.board === "change" ? this.hooks.onEmbedChange(id, Array.isArray(m.edits) ? m.edits : []) : false;
      this.nodes.get(id)?.iframe?.contentWindow?.postMessage({ __wb: 1, t: "changed", seq: m.seq, ok }, "*");
    } else if (m.t === "show") {
      if (typeof m.id === "string") this.hooks.onShow(m.id);
    } else if (m.t === "escape") {
      this.hooks.onEmbedEscape(id);
    }
  }

  private measureSketch(id: string, f: HTMLIFrameElement) {
    const doc = f.contentDocument;
    if (!doc) return;
    const m = doc.querySelector("main") ?? doc.body;
    if (!m) return;
    const h = Math.max(40, Math.min(4000, Math.ceil(m.getBoundingClientRect().bottom + 2)));
    if (Math.abs((this.sketchH.get(id) ?? 0) - h) > 1) {
      this.sketchH.set(id, h);
      const n = this.nodes.get(id);
      if (n) n.dom.style.height = `${h}px`;
      this.render();
      document.dispatchEvent(new CustomEvent("wb:layout"));
    }
  }

  /** 埋め込みに保存内容を送り直す（元に戻すなどで state が変わったとき） */
  pushState(id: string, state: unknown) {
    let v: unknown = null;
    try { v = typeof state === "string" ? JSON.parse(state) : null; } catch {}
    this.nodes.get(id)?.iframe?.contentWindow?.postMessage({ __wb: 1, t: "state", state: v }, "*");
  }

  private scheduleBoardRead() {
    clearTimeout(this.boardTimer);
    this.boardTimer = window.setTimeout(() => {
      for (const el of this.visible()) if (el.type === "html" && (el.board === "read" || el.board === "change")) this.sendBoard(el.id);
    }, 60);
  }

  private sendBoard(id: string) {
    const el = this.getBoard().els.get(id);
    if (!el || (el.board !== "read" && el.board !== "change")) return;
    const n = this.nodes.get(id);
    n?.iframe?.contentWindow?.postMessage({ __wb: 1, t: "board", board: this.boardView(id, el.board === "change") }, "*");
  }

  private boardView(self: string, canChange: boolean) {
    const b = this.getBoard();
    const list = this.visible();
    const sections = list.filter((e) => e.type === "container").map((e) => ({ id: e.id, box: this.boxes.get(e.id) }));
    const items = list.map((e) => {
      const box = this.boxOf(e.id);
      const it: any = { id: e.id, type: e.type, locked: !!e.locked };
      if (e.type !== "arrow" && box) Object.assign(it, { x: box.x, y: box.y, w: box.w, h: box.h });
      if (box && e.type !== "container") {
        const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
        const sec = sections.find((s) => s.box && s.id !== e.id && cx >= s.box.x && cx <= s.box.x + s.box.w && cy >= s.box.y && cy <= s.box.y + s.box.h);
        if (sec) it.in = sec.id;
      }
      for (const k of ["text", "color", "size", "textAlign", "kind", "stroke", "hollow", "label", "dash", "title", "on", "face"]) if (e[k] !== undefined) it[k] = e[k];
      if (e.type === "arrow") {
        it.from = e.from; it.to = e.to;
        it.heads = Array.isArray(e.heads) ? e.heads : e.head === "both" ? ["arrow", "arrow"] : e.head === "none" ? ["none", "none"] : ["none", "arrow"];
      }
      if (e.type === "table") {
        const cols = Object.entries(e.cols ?? {}).sort((a: any, c: any) => a[1].at - c[1].at).map(([k]) => k);
        it.rows = Object.values(e.rows ?? {}).sort((a: any, c: any) => a.at - c.at).map((r: any) => cols.map((c) => String(r[c] ?? "")));
      }
      return it;
    });
    return { title: b.title, self, canChange, items };
  }
}

// ---------- 小物 ----------

/** クラス名で子要素を取り出す（なければ作る） */
function child(d: HTMLElement, cls: string): HTMLElement {
  let c = d.querySelector<HTMLElement>(`:scope > .${cls}`);
  if (!c) {
    c = document.createElement("div");
    c.className = cls;
    d.prepend(c);
  }
  return c;
}

/** iframe を（再読み込みさせずに）置き、上に操作よけの shield を重ねる */
function placeFrame(d: HTMLElement, f: HTMLIFrameElement): HTMLElement {
  d.querySelectorAll(":scope > iframe").forEach((o) => { if (o !== f) o.remove(); });
  if (f.parentNode !== d) d.appendChild(f);
  let sh = d.querySelector<HTMLElement>(":scope > .shield");
  if (!sh) {
    sh = document.createElement("div");
    sh.className = "shield";
  }
  if (sh.previousSibling !== f || sh.parentNode !== d) d.appendChild(sh);
  return sh;
}

function num(v: unknown, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function r1(n: number) {
  return Math.round(n * 10) / 10;
}
function hasPlace(el: El) {
  return Number.isFinite(Number(el.x)) && Number.isFinite(Number(el.y)) && el.x !== undefined;
}
export function rotationOf(el: El): number {
  const r = Number(el.rotation);
  return Number.isFinite(r) ? r : 0;
}
function parseNum(s: string): number | null {
  const m = /-?\d[\d,]*(\.\d+)?/.exec(s.replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}
function hexRgb(h: string) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a: string, b: string, t: number) {
  const A = hexRgb(a), B = hexRgb(b);
  return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("");
}
function darken(h: string) {
  return mix(h, "#000000", 0.25);
}

function head(tip: Pt, prev: Pt, kind: string, color: string, sw: number): string {
  if (kind === "none") return "";
  const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
  if (kind === "circle") {
    return `<circle cx="${tip[0]}" cy="${tip[1]}" r="${3 + sw}" fill="${color}"/>`;
  }
  const L = 8 + sw * 2, W = 4.5 + sw;
  const bx = tip[0] - Math.cos(ang) * L, by = tip[1] - Math.sin(ang) * L;
  const px = -Math.sin(ang) * W, py = Math.cos(ang) * W;
  return `<path d="M${r1(tip[0])} ${r1(tip[1])}L${r1(bx + px)} ${r1(by + py)}L${r1(bx - px)} ${r1(by - py)}Z" fill="${color}" stroke="${color}" stroke-width="1" stroke-linejoin="round"/>`;
}
