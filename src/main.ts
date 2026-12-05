// Whiteboard Player — Claude Whiteboard の書き出しを再生・編集するアプリ

import { Board, El, emptyBoard, parseBoard, serializeBoard, pageOf, nextId, snapshot, restore, Snapshot, Pt, setBlobServed } from "./model";
import { ArtifactSync, SyncStatus, inlineServedAssets } from "./artifact";
import { Renderer, rotationOf } from "./render";
import { Box, Side, boxUnion, intersects, contains, rotatePt, normDeg } from "./geometry";
import { FILLS, INKS, FILL_NAMES, INK_NAMES, textSize, fillColor, sectionFill } from "./theme";
import { Guides, snapMove, snapValue, linesFor, toGrid, GRID } from "./snap";
import { exportWorld, ExportFormat } from "./export";
import { htmlTitle } from "./markdown";
import * as io from "./io";
import { Agent, AgentHost } from "./agent";
import { PageChat } from "./ai-chat";
import * as DG from "./diagrams";
import * as FTA from "./diagrams/fta";
import type { DNode as DG_DNode } from "./diagrams/types";
import sampleText from "../samples/sample.whiteboard.json?raw";

// ---------------- 状態 ----------------

type Tool = "select" | "hand" | "sticky" | "rect" | "ellipse" | "diamond" | "text" | "section" | "arrow" | "pen" | "eraser" | "laser" | "image";

const S = {
  board: emptyBoard() as Board,
  page: "p1",
  path: null as string | null,
  dirty: false,
  sel: new Set<string>(),
  tool: "select" as Tool,
  play: false,
  view: { x: 0, y: 0, z: 1 },
  undo: [] as Snapshot[],
  redo: [] as Snapshot[],
  clipboard: null as El[] | null,
  penColor: "ink",
  fillColor: "green",
  hover: null as string | null, // 接続点を出している要素
  guides: null as Guides | null, // スマートガイドの線
  styleClip: null as Record<string, any> | null, // 書式のコピー
};

const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!;
const viewport = $("#viewport");
const world = $("#world");
const overlay = $("#overlay");
const marqueeEl = $("#marquee");
const titleInput = $<HTMLInputElement>("#title");
let agent: Agent | null = null;
let editingId: string | null = null;
/** アーティファクト版でデータベースと同期しているとき */
let sync: ArtifactSync | null = null;

const R = new Renderer(
  world,
  {
    onEmbedSave(id, state) {
      const el = S.board.els.get(id);
      if (!el) return;
      const txt = JSON.stringify(state ?? null);
      if (txt.length > 16000) return toast("埋め込みの保存データが 16,000 文字を超えたため保存しませんでした");
      el.state = txt;
      markDirty();
    },
    onEmbedChange(id, edits) {
      return applyEmbedEdits(id, edits);
    },
    onShow(id) {
      const b = R.boxOf(id);
      if (b) centerOn(b);
    },
    onEmbedEscape(id) {
      R.live.delete(id);
      renderAll();
      viewport.focus();
    },
  },
  () => S.board,
  () => S.page,
);

// ---------------- 描画まわり ----------------

function renderAll() {
  if (!drag && !editor) DG.relayoutAll(S.board);
  R.playMode = S.play;
  R.render();
  applyView();
  drawOverlay();
  drawProps();
  drawPages();
  drawTools();
  $("#empty").hidden = S.board.els.size > 0;
  if (!$("#outline").hidden) drawOutline();
}

function toScreen(b: Box): Box {
  const { x, y, z } = S.view;
  return { x: b.x * z + x, y: b.y * z + y, w: b.w * z, h: b.h * z };
}

function ptScreen(p: Pt): Pt {
  return [p[0] * S.view.z + S.view.x, p[1] * S.view.z + S.view.y];
}

function toWorld(clientX: number, clientY: number): Pt {
  const r = viewport.getBoundingClientRect();
  return [(clientX - r.left - S.view.x) / S.view.z, (clientY - r.top - S.view.y) / S.view.z];
}

function rotOf(el: El | undefined): number {
  return el ? rotationOf(el) : 0;
}

function addDiv(cls: string, x: number, y: number, extra?: (d: HTMLDivElement) => void): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  d.style.left = `${x}px`;
  d.style.top = `${y}px`;
  extra?.(d);
  overlay.appendChild(d);
  return d;
}

/** 回転を考えた、要素上の点（rx, ry は 0〜1 の位置、off は外向きのずらし量 px） */
function elPoint(id: string, rx: number, ry: number, offX = 0, offY = 0): Pt {
  const el = S.board.els.get(id);
  const b = R.rawBox(id)!;
  const p: Pt = [b.x + b.w * rx + offX / S.view.z, b.y + b.h * ry + offY / S.view.z];
  return ptScreen(rotatePt(p, [b.x + b.w / 2, b.y + b.h / 2], rotOf(el)));
}

const HANDLE_POS: Record<string, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };

function cursorFor(deg: number): string {
  const a = ((Math.round(deg / 45) % 4) + 4) % 4;
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][a];
}

function drawOverlay() {
  overlay.replaceChildren();
  drawClaimFrames();
  if (S.play) return;
  drawGuides();
  const ids = [...S.sel].filter((id) => S.board.els.has(id) && pageOf(S.board.els.get(id)!) === S.page);
  const boxed = ids.filter((id) => S.board.els.get(id)!.type !== "arrow" && R.rawBox(id));
  for (const id of ids) {
    const el = S.board.els.get(id)!;
    if (el.type === "arrow") {
      const pts = R.arrowPts.get(id);
      if (!pts) continue;
      for (const [i, p] of [[0, pts[0]], [1, pts[pts.length - 1]]] as [number, Pt][]) {
        const s = ptScreen(p);
        addDiv("handle end", s[0], s[1], (h) => { h.dataset.end = i === 0 ? "from" : "to"; h.dataset.id = id; });
      }
      continue;
    }
    const b = R.rawBox(id);
    if (!b) continue;
    const s = toScreen(b);
    addDiv("sel-rect" + (el.locked ? " locked" : "") + (boxed.length > 1 ? " thin" : ""), s.x, s.y, (r) => {
      r.style.width = `${s.w}px`;
      r.style.height = `${s.h}px`;
      const rot = rotOf(el);
      if (rot) r.style.transform = `rotate(${rot}deg)`;
    });
  }
  if (drag && drag.kind !== "marquee") return; // 操作中は持ち手を出さない
  if (boxed.length === 1 && ids.length === 1) {
    const el = S.board.els.get(boxed[0])!;
    if (!el.locked) {
      const rot = rotOf(el);
      for (const hd of resizeHandlesFor(el)) {
        const [rx, ry] = HANDLE_POS[hd];
        const [x, y] = elPoint(el.id, rx, ry);
        addDiv(`handle rs`, x, y, (h) => {
          h.dataset.handle = hd;
          h.dataset.id = el.id;
          h.style.cursor = cursorFor(Math.atan2(ry - 0.5, rx - 0.5) * 180 / Math.PI + rot);
          if (rot) h.style.transform = `rotate(${rot}deg)`;
        });
      }
      if (el.type !== "sticker") {
        const [x, y] = elPoint(el.id, 1, 0, 18, -18);
        addDiv("handle rot", x, y, (h) => { h.dataset.rot = el.id; h.title = "回転（Shift で 15° ずつ）"; });
      }
      // 故障の木のノードは、下にゲートがあるので「＋」を出さない（＋子 / Tab で足す）
      const ftaNode = DG.rootIdOf(el) && DG.optsOf(S.board.els.get(DG.rootIdOf(el)!)!).kind === "fta";
      if ((el.type === "shape" || el.type === "note") && !ftaNode) {
        for (const [side, rx, ry, ox, oy] of [["top", 0.5, 0, 0, -30], ["right", 1, 0.5, 30, 0], ["bottom", 0.5, 1, 0, 30], ["left", 0, 0.5, -30, 0]] as [string, number, number, number, number][]) {
          const [x, y] = elPoint(el.id, rx, ry, ox, oy);
          addDiv("plus", x, y, (h) => { h.dataset.plus = side; h.dataset.id = el.id; h.textContent = "+"; h.title = "隣に追加（Ctrl+矢印キー）"; });
        }
      }
    }
  } else if (boxed.length > 1 || (ids.length > 1 && boxed.length >= 1)) {
    const u = boxUnion(boxed.map((id) => R.boxOf(id)!).filter(Boolean));
    if (u) {
      const s = toScreen(u);
      addDiv("group-rect", s.x, s.y, (r) => { r.style.width = `${s.w}px`; r.style.height = `${s.h}px`; });
      for (const [hd, [rx, ry]] of Object.entries(HANDLE_POS)) {
        addDiv("handle rs", s.x + s.w * rx, s.y + s.h * ry, (h) => { h.dataset.handle = hd; h.dataset.group = "1"; h.style.cursor = cursorFor(Math.atan2(ry - 0.5, rx - 0.5) * 180 / Math.PI); });
      }
      addDiv("handle rot", s.x + s.w + 18, s.y - 18, (h) => { h.dataset.rot = "group"; h.title = "回転（Shift で 15° ずつ）"; });
    }
  }
  // カーソルが乗っている要素の接続点
  const hv = S.hover && S.board.els.get(S.hover);
  if (hv && S.tool === "select" && !drag && R.rawBox(hv.id) && CONNECTABLE.has(hv.type) && !hv.locked && !(S.sel.size === 1 && S.sel.has(hv.id))) {
    for (const [side, rx, ry] of [["top", 0.5, 0], ["right", 1, 0.5], ["bottom", 0.5, 1], ["left", 0, 0.5]] as [string, number, number][]) {
      const [x, y] = elPoint(hv.id, rx, ry);
      addDiv("conn", x, y, (h) => { h.dataset.conn = side; h.dataset.id = hv.id; h.title = "ドラッグで矢印"; });
    }
  }
}

const CONNECTABLE = new Set(["shape", "note", "image", "html", "table", "link", "text"]);

function drawGuides() {
  const g = S.guides;
  if (!g) return;
  for (const v of g.v) {
    const a = ptScreen([v.x, v.y1]), b = ptScreen([v.x, v.y2]);
    addDiv("guide v", a[0], a[1], (d) => { d.style.height = `${b[1] - a[1]}px`; });
  }
  for (const h of g.h) {
    const a = ptScreen([h.x1, h.y]), b = ptScreen([h.x2, h.y]);
    addDiv("guide h", a[0], a[1], (d) => { d.style.width = `${b[0] - a[0]}px`; });
  }
  for (const gp of g.gaps) {
    const a = ptScreen([gp.x1, gp.y1]), b = ptScreen([gp.x2, gp.y2]);
    const horiz = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
    addDiv(`guide gap ${horiz ? "gh" : "gv"}`, Math.min(a[0], b[0]), Math.min(a[1], b[1]), (d) => {
      if (horiz) d.style.width = `${Math.abs(b[0] - a[0])}px`;
      else d.style.height = `${Math.abs(b[1] - a[1])}px`;
    });
  }
}

/** エージェントの作業中の枠 */
function drawClaimFrames() {
  if (!agent) return;
  for (const { box, who } of agent.claimBoxes(S.page)) {
    const s = toScreen({ x: box.x - 8, y: box.y - 8, w: box.w + 16, h: box.h + 16 });
    const f = document.createElement("div");
    f.className = "claim-frame";
    Object.assign(f.style, { left: `${s.x}px`, top: `${s.y}px`, width: `${s.w}px`, height: `${s.h}px` });
    const tag = document.createElement("div");
    tag.className = "claim-tag";
    tag.textContent = `${who} が作業中…`;
    f.appendChild(tag);
    overlay.appendChild(f);
  }
}

function resizeHandlesFor(el: El): string[] {
  switch (el.type) {
    case "shape":
    case "container":
    case "note":
    case "html":
    case "stroke":
      return ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
    case "image":
      return typeof el.sketch === "string" ? ["e", "w"] : ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
    case "text":
      return ["e", "w"];
    case "sticker":
      return ["se"];
    default:
      return [];
  }
}

// ---------------- 履歴 ----------------

function pushHistory() {
  S.undo.push(snapshot(S.board));
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
}

function commit(fn: () => void) {
  pushHistory();
  fn();
  markDirty();
  renderAll();
}

function markDirty() {
  if (!S.dirty) {
    S.dirty = true;
    updateTitleBar();
  }
  sync?.schedule();
}

function undoRedo(from: Snapshot[], to: Snapshot[]) {
  const s = from.pop();
  if (!s) return;
  to.push(snapshot(S.board));
  const before = new Map([...S.board.els].map(([id, e]) => [id, e.state]));
  restore(S.board, s);
  if (!S.board.pages.some((p) => p.id === S.page && !p.gone)) S.page = firstPage();
  for (const [id, e] of S.board.els) if (e.type === "html" && before.get(id) !== e.state) R.pushState(id, e.state);
  for (const id of [...S.sel]) if (!S.board.els.has(id)) S.sel.delete(id);
  titleInput.value = S.board.title;
  markDirty();
  renderAll();
}

// ---------------- ボードの読み込み・保存 ----------------

function firstPage(): string {
  return S.board.pages.find((p) => !p.gone)?.id ?? "p1";
}

function loadBoard(b: Board, path: string | null) {
  R.reset();
  S.board = b;
  S.path = path;
  S.page = firstPage();
  S.sel.clear();
  S.undo = [];
  S.redo = [];
  S.dirty = false;
  S.hover = null;
  titleInput.value = b.title;
  updateTitleBar();
  addRecent(path);
  renderAll();
  if (!restoreView()) {
    fit();
    // スケッチの高さ確定後にもう一度合わせる
    setTimeout(() => { renderAll(); fit(); }, 400);
  } else setTimeout(() => renderAll(), 400);
}

function openText(text: string, path: string | null) {
  try {
    loadBoard(parseBoard(text), path);
    if (sync) markDirty(); // アーティファクト版: 読み込んだ内容でデータベースを置き換える
    toast(`${S.board.els.size} 個の要素を読み込みました`);
  } catch (e) {
    toast("読み込めませんでした: " + (e as Error).message);
  }
}

/** 開く・新規の前の確認。アーティファクト版では、ボードを置き換えてよいかを聞く */
async function confirmReplace(): Promise<boolean> {
  if (sync) {
    if (sync.readOnly) {
      toast("このボードを変更する権限がありません");
      return false;
    }
    return !S.board.els.size || io.askYesNo("今のボードを置き換えますか？\nこのアーティファクトを開いているほかの人にも反映されます。元に戻すには Ctrl+Z を使います。");
  }
  return !S.dirty || io.askYesNo("保存していない変更を破棄して開きますか？");
}

async function cmdOpen() {
  if (!(await confirmReplace())) return;
  const r = await io.pickOpen();
  if (r) openText(r.text, r.path);
}

async function cmdNew() {
  if (!(await confirmReplace())) return;
  loadBoard(emptyBoard(), null);
  if (sync) markDirty();
}

function suggestedName() {
  return (S.board.title || "whiteboard").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) + ".json";
}

async function cmdSave(as = false) {
  if (io.isArtifact) {
    // アーティファクト版は自動で保存される。ここでは JSON を書き出す
    try {
      const b = { ...S.board, assets: { ...S.board.assets } };
      await inlineServedAssets(b);
      if (await io.download(suggestedName(), serializeBoard(b))) toast("JSON を書き出しました");
    } catch (e) {
      toast("書き出せませんでした: " + (e as Error).message);
    }
    return;
  }
  const text = serializeBoard(S.board);
  if (!io.isTauri) {
    await io.download(suggestedName(), text);
    S.dirty = false;
    updateTitleBar();
    return;
  }
  let p = S.path;
  if (as || !p) p = await io.pickSave(suggestedName());
  if (!p) return;
  try {
    await io.writeText(p, text);
    S.path = p;
    S.dirty = false;
    updateTitleBar();
    addRecent(p);
    clearBackup();
    toast("保存しました");
  } catch (e) {
    toast("保存できませんでした: " + String(e));
  }
}

function updateTitleBar() {
  $("#dirty").classList.toggle("on", S.dirty && !sync);
  const name = sync ? "アーティファクト" : S.path ? S.path.split(/[\\/]/).pop() : "未保存";
  io.setWindowTitle(`${S.dirty ? "● " : ""}${S.board.title} — ${name}`);
}

// ---------------- 表示 ----------------

const ZMIN = 0.05, ZMAX = 8;
let viewAnim = 0;
let viewSaveTimer = 0;
let minimapQueued = false;

function applyView() {
  const { x, y, z } = S.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  viewport.style.backgroundPosition = `${x}px ${y}px`;
  viewport.style.backgroundSize = `${GRID * z}px ${GRID * z}px`;
  $("#zoom-pct").textContent = `${Math.round(z * 100)}%`;
  queueMinimap();
  clearTimeout(viewSaveTimer);
  viewSaveTimer = window.setTimeout(saveView, 400);
}

function pageBoxes(): Box[] {
  const out: Box[] = [];
  for (const el of R.visible()) {
    const b = R.boxOf(el.id);
    if (b) out.push(b);
  }
  return out;
}

/** 箱が画面に収まる表示（最大 maxZ） */
function viewFor(u: Box | null, pad = 60, maxZ = 1.5) {
  const r = viewport.getBoundingClientRect();
  if (!u || r.width === 0) return { x: r.width / 2, y: r.height / 3, z: 1 };
  const z = Math.min(maxZ, Math.max(ZMIN, Math.min((r.width - pad * 2) / Math.max(u.w, 1), (r.height - pad * 2) / Math.max(u.h, 1))));
  return { z, x: (r.width - u.w * z) / 2 - u.x * z, y: (r.height - u.h * z) / 2 - u.y * z };
}

/** 表示をなめらかに動かす（ms = 0 ですぐ） */
function animateView(to: { x: number; y: number; z: number }, ms = 240) {
  cancelAnimationFrame(viewAnim);
  hideEditor(true);
  if (ms <= 0 || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    S.view = { ...to };
    applyView();
    drawOverlay();
    return;
  }
  const from = { ...S.view };
  const t0 = performance.now();
  // 倍率は対数で補間し、画面中央が自然に動くようにする
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * e);
    S.view = { z, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
    applyView();
    drawOverlay();
    if (k < 1) viewAnim = requestAnimationFrame(step);
  };
  viewAnim = requestAnimationFrame(step);
}

function fit(animate = false) {
  animateView(viewFor(boxUnion(pageBoxes())), animate ? 240 : 0);
}

function fitSelection() {
  const u = boxUnion([...S.sel].map((id) => R.boxOf(id)).filter((b): b is Box => !!b));
  if (u) animateView(viewFor(u, 80, 2));
  else fit(true);
}

function centerOn(b: Box, animate = true) {
  const r = viewport.getBoundingClientRect();
  animateView({ z: S.view.z, x: r.width / 2 - (b.x + b.w / 2) * S.view.z, y: r.height / 2 - (b.y + b.h / 2) * S.view.z }, animate ? 240 : 0);
}

/** 画面上の (cx, cy) を中心に倍率を変える */
function zoomTo(z: number, cx?: number, cy?: number, animate = false) {
  const r = viewport.getBoundingClientRect();
  cx ??= r.width / 2;
  cy ??= r.height / 2;
  const nz = Math.min(ZMAX, Math.max(ZMIN, z));
  const k = nz / S.view.z;
  const to = { z: nz, x: cx - (cx - S.view.x) * k, y: cy - (cy - S.view.y) * k };
  if (animate) animateView(to, 180);
  else {
    cancelAnimationFrame(viewAnim);
    S.view = to;
    applyView();
    drawOverlay();
    hideEditor(true);
  }
}

function zoomAt(factor: number, cx: number, cy: number) {
  zoomTo(S.view.z * factor, cx, cy);
}

const ZOOM_STEPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
function zoomStep(dir: 1 | -1) {
  const z = S.view.z;
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z * 1.01) ?? ZMAX : [...ZOOM_STEPS].reverse().find((s) => s < z / 1.01) ?? ZMIN;
  zoomTo(next, undefined, undefined, true);
}

// 表示位置の記憶（ファイル×ページごと、端末に保存）
function viewKey(page = S.page) {
  return `${S.path ?? "untitled:" + S.board.title}::${page}`;
}
function saveView() {
  try {
    const all = JSON.parse(localStorage.getItem("wb.views") ?? "{}");
    all[viewKey()] = { ...S.view, at: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > 300) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 300).forEach((k) => delete all[k]);
    localStorage.setItem("wb.views", JSON.stringify(all));
  } catch {}
}
function restoreView(): boolean {
  try {
    const v = JSON.parse(localStorage.getItem("wb.views") ?? "{}")[viewKey()];
    if (v && [v.x, v.y, v.z].every(Number.isFinite)) {
      S.view = { x: v.x, y: v.y, z: v.z };
      applyView();
      drawOverlay();
      return true;
    }
  } catch {}
  return false;
}

/** ページを切り替える（前回の表示位置に戻す） */
function gotoPage(id: string) {
  if (S.page === id) return;
  saveView();
  S.page = id;
  S.sel.clear();
  S.hover = null;
  R.live.clear();
  renderAll();
  if (!restoreView()) fit();
}

// ---------- ズームの操作部とミニマップ ----------

const settings = {
  grid: true,
  snapGrid: false,
  guides: true,
  minimap: true,
};
try { Object.assign(settings, JSON.parse(localStorage.getItem("wb.settings") ?? "{}")); } catch {}
function saveSettings() {
  try { localStorage.setItem("wb.settings", JSON.stringify(settings)); } catch {}
  viewport.classList.toggle("nogrid", !settings.grid);
  $("#minimap").hidden = !settings.minimap;
  $("#zoom-map").classList.toggle("on", settings.minimap);
  queueMinimap();
}

function zoomMenu(anchor: HTMLElement) {
  const chk = (on: boolean) => (on ? "✓ " : "　");
  openMenu(anchor, [
    { label: "全体を表示", key: "Shift+1", run: () => fit(true) },
    { label: "選択範囲に合わせる", key: "Shift+2", run: fitSelection, disabled: !S.sel.size },
    "sep",
    { label: "50%", run: () => zoomTo(0.5, undefined, undefined, true) },
    { label: "100%", key: "Shift+0", run: () => zoomTo(1, undefined, undefined, true) },
    { label: "200%", run: () => zoomTo(2, undefined, undefined, true) },
    "sep",
    { label: chk(settings.grid) + "グリッドを表示", run: () => { settings.grid = !settings.grid; saveSettings(); } },
    { label: chk(settings.snapGrid) + "グリッドに吸着", run: () => { settings.snapGrid = !settings.snapGrid; saveSettings(); } },
    { label: chk(settings.guides) + "スマートガイド", run: () => { settings.guides = !settings.guides; saveSettings(); } },
    { label: chk(settings.minimap) + "ミニマップ", run: () => { settings.minimap = !settings.minimap; saveSettings(); } },
  ], "up");
}

function queueMinimap() {
  if (minimapQueued || !settings.minimap) return;
  minimapQueued = true;
  requestAnimationFrame(() => {
    minimapQueued = false;
    drawMinimap();
  });
}

let mmMap: { ox: number; oy: number; k: number } | null = null;

function drawMinimap() {
  const cv = $<HTMLCanvasElement>("#minimap");
  if (cv.hidden) return;
  const dpr = devicePixelRatio || 1;
  const W = 200, H = 130;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const r = viewport.getBoundingClientRect();
  const vw: Box = { x: -S.view.x / S.view.z, y: -S.view.y / S.view.z, w: r.width / S.view.z, h: r.height / S.view.z };
  const u = boxUnion([...pageBoxes(), vw])!;
  const pad = 8;
  const k = Math.min((W - pad * 2) / u.w, (H - pad * 2) / u.h);
  const ox = pad + (W - pad * 2 - u.w * k) / 2 - u.x * k, oy = pad + (H - pad * 2 - u.h * k) / 2 - u.y * k;
  mmMap = { ox, oy, k };
  for (const el of R.visible()) {
    if (el.type === "arrow") continue;
    const b = R.boxOf(el.id);
    if (!b) continue;
    g.fillStyle = el.type === "container" ? sectionFill(el.color) : el.type === "shape" || el.type === "note" ? (el.hollow ? "#d6d3c8" : fillColor(el.color, el.type === "note" ? "yellow" : "green")) : el.type === "text" ? "#b9b6ab" : "#e2dfd6";
    g.fillRect(ox + b.x * k, oy + b.y * k, Math.max(1.5, b.w * k), Math.max(1.5, b.h * k));
  }
  g.strokeStyle = "#d97757";
  g.lineWidth = 1.5;
  g.strokeRect(ox + vw.x * k, oy + vw.y * k, vw.w * k, vw.h * k);
}

function minimapJump(e: PointerEvent) {
  if (!mmMap) return;
  const cv = $<HTMLCanvasElement>("#minimap");
  const rr = cv.getBoundingClientRect();
  const wx = (e.clientX - rr.left - mmMap.ox) / mmMap.k, wy = (e.clientY - rr.top - mmMap.oy) / mmMap.k;
  const r = viewport.getBoundingClientRect();
  cancelAnimationFrame(viewAnim);
  S.view.x = r.width / 2 - wx * S.view.z;
  S.view.y = r.height / 2 - wy * S.view.z;
  applyView();
  drawOverlay();
}

// ---------------- 選択 ----------------

function groupMates(id: string): string[] {
  const el = S.board.els.get(id);
  if (!el?.groups?.length) return [id];
  const gs = new Set(el.groups);
  const out: string[] = [];
  for (const e of S.board.els.values()) if (pageOf(e) === S.page && e.groups?.some((g) => gs.has(g))) out.push(e.id);
  return out;
}

function select(ids: string[], add = false) {
  if (!add) S.sel.clear();
  for (const id of ids) S.sel.add(id);
  drawOverlay();
  drawProps();
}

/** 動かすときに一緒に動くもの: グループ、セクションの中身、乗っているステッカー */
function movingSet(): Set<string> {
  const ids = new Set<string>();
  for (const id of S.sel) for (const m of groupMates(id)) ids.add(m);
  for (const id of [...ids]) if (DG.rootIdOf(S.board.els.get(id))) for (const m of DG.subtree(S.board, id)) ids.add(m);
  for (const id of [...ids]) {
    const el = S.board.els.get(id);
    if (el?.type === "container") {
      const cb = R.boxOf(id);
      if (!cb) continue;
      for (const o of R.visible()) {
        if (o.id === id || o.type === "arrow") continue;
        const ob = R.boxOf(o.id);
        if (ob && contains(cb, ob)) ids.add(o.id);
      }
    }
  }
  for (const e of S.board.els.values()) if (e.type === "sticker" && typeof e.on === "string" && ids.has(e.on)) ids.add(e.id);
  for (const id of [...ids]) if (S.board.els.get(id)?.locked) ids.delete(id);
  return ids;
}

// ---------------- 編集操作 ----------------

function addElements(els: El[]) {
  for (const el of els) {
    if (S.page !== "p1") el.page = S.page;
    else delete el.page;
    S.board.els.set(el.id, el);
    insertOrder(el);
  }
}

/** 新しい要素の重なり順: セクションは他のセクションの手前・それ以外の奥、他は一番手前 */
function insertOrder(el: El) {
  if (el.type === "container") {
    let i = 0;
    while (i < S.board.order.length && S.board.els.get(S.board.order[i])?.type === "container") i++;
    S.board.order.splice(i, 0, el.id);
  } else S.board.order.push(el.id);
}

function removeIds(ids: Iterable<string>) {
  const del = new Set(ids);
  for (const id of [...del]) if (S.board.els.get(id)?.locked) del.delete(id);
  // 図のノードは子孫と枝ごと消す
  for (const id of [...del]) for (const m of DG.subtree(S.board, id)) del.add(m);
  // 付いている矢印・ステッカーも消す
  for (const e of S.board.els.values()) {
    if (e.type === "arrow" && (del.has(e.from) || del.has(e.to))) del.add(e.id);
    if (e.type === "sticker" && del.has(e.on)) del.add(e.id);
  }
  for (const id of del) {
    S.board.els.delete(id);
    S.sel.delete(id);
  }
  S.board.order = S.board.order.filter((id) => !del.has(id));
}

function cmdDelete() {
  if (!S.sel.size) return;
  commit(() => removeIds([...S.sel]));
}

function cmdDuplicate(offset = 24) {
  const src = [...movingSet()].map((id) => S.board.els.get(id)!).filter(Boolean);
  pasteEls(src.map((e) => structuredClone(e)), offset);
}

function pasteEls(els: El[], offset = 24) {
  if (!els.length) return;
  const ids = nextId(S.board, els.length);
  const map = new Map(els.map((e, i) => [e.id, ids[i]]));
  const groupMap = new Map<string, string>();
  const out: El[] = els.map((e) => {
    const n: El = structuredClone(e);
    n.id = map.get(e.id)!;
    delete n.locked;
    if (typeof n.x === "number") n.x += offset;
    if (typeof n.y === "number") n.y += offset;
    if (n.type === "arrow") {
      for (const k of ["from", "to"]) {
        if (typeof n[k] === "string") n[k] = map.get(n[k]) ?? n[k];
        else if (Array.isArray(n[k])) n[k] = [n[k][0] + offset, n[k][1] + offset];
      }
    }
    if (n.type === "sticker" && typeof n.on === "string") n.on = map.get(n.on) ?? n.on;
    if (n.dg && typeof n.dg === "object") for (const k of ["d", "p", "c"]) if (typeof n.dg[k] === "string") n.dg[k] = map.get(n.dg[k]) ?? n.dg[k];
    if (n.groups) n.groups = n.groups.map((g) => groupMap.get(g) ?? (groupMap.set(g, newGroupId()), groupMap.get(g)!));
    return n;
  });
  // 矢印の相手がコピーに含まれず、別ページにもない場合は外す
  const keep = out.filter((n) => n.type !== "arrow" || ((typeof n.from !== "string" || S.board.els.has(n.from) || out.some((o) => o.id === n.from)) && (typeof n.to !== "string" || S.board.els.has(n.to) || out.some((o) => o.id === n.to))));
  commit(() => {
    addElements(keep);
    select(keep.map((e) => e.id));
  });
}

function newGroupId() {
  return "g" + Math.random().toString(36).slice(2, 8);
}

function cmdGroup(on: boolean) {
  const ids = [...S.sel];
  if (!ids.length) return;
  commit(() => {
    if (on) {
      const g = newGroupId();
      for (const id of ids) {
        const e = S.board.els.get(id)!;
        e.groups = [...(e.groups ?? []), g];
      }
    } else {
      for (const id of ids) delete S.board.els.get(id)!.groups;
    }
  });
}

function cmdOrder(front: boolean) {
  const ids = [...movingSet()];
  if (!ids.length) return;
  commit(() => {
    const set = new Set(ids);
    const rest = S.board.order.filter((id) => !set.has(id));
    const moving = S.board.order.filter((id) => set.has(id));
    S.board.order = front ? [...rest, ...moving] : [...moving, ...rest];
  });
}

function setProp(key: string, value: any, filter: (e: El) => boolean = () => true) {
  const ids = [...S.sel].filter((id) => filter(S.board.els.get(id)!));
  if (!ids.length) return;
  commit(() => {
    for (const id of ids) {
      const e = S.board.els.get(id)!;
      if (value === undefined) delete e[key];
      else e[key] = value;
    }
  });
}

/** 埋め込みからの change(edits) を適用（Whiteboard の仕様どおりの項目だけ） */
function applyEmbedEdits(_from: string, edits: any[]): boolean {
  if (!Array.isArray(edits) || edits.length > 200) return false;
  const allowed: Record<string, string[]> = {
    shape: ["x", "y", "w", "h", "text", "color", "size", "textAlign", "kind", "stroke", "hollow"],
    note: ["x", "y", "w", "h", "text", "color", "size", "textAlign"],
    container: ["x", "y", "w", "h", "text", "color"],
    text: ["x", "y", "w", "text", "color", "size", "textAlign"],
    arrow: ["from", "to", "label", "heads", "dash", "color"],
  };
  const tmp = new Map<string, string>();
  const ops: (() => void)[] = [];
  const newEls: El[] = [];
  for (const ed of edits) {
    if (!ed || typeof ed.id !== "string") return false;
    if (ed.type) {
      if (!["shape", "text", "container", "arrow"].includes(ed.type)) return false;
      const [nid] = nextId(S.board, newEls.length + 1).slice(-1);
      tmp.set(ed.id, nid);
      const { id: _i, ...rest } = ed;
      newEls.push({ ...rest, id: nid });
      continue;
    }
    const el = S.board.els.get(ed.id);
    if (!el || el.locked) return false;
    if (ed.remove) {
      if (el.type === "html") return false;
      ops.push(() => removeIds([el.id]));
      continue;
    }
    const keys = Object.keys(ed).filter((k) => k !== "id");
    const ok = allowed[el.type] ?? ["x", "y"];
    if (keys.some((k) => !ok.includes(k))) return false;
    ops.push(() => {
      for (const k of keys) {
        if (k === "w" && el.type === "text") el.wrap = ed.w;
        else el[k] = ed[k];
      }
    });
  }
  for (const n of newEls) {
    if (n.type === "arrow") {
      if (typeof n.from === "string" && tmp.has(n.from)) n.from = tmp.get(n.from);
      if (typeof n.to === "string" && tmp.has(n.to)) n.to = tmp.get(n.to);
    }
    if (n.type === "text" && n.w !== undefined) {
      n.wrap = n.w;
      delete n.w;
    }
  }
  commit(() => {
    for (const op of ops) op();
    addElements(newEls);
  });
  return true;
}

// ---------------- テキスト編集 ----------------

let editor: HTMLTextAreaElement | null = null;
let editorCommit: ((v: string) => void) | null = null;

function showEditor(rect: Box, value: string, opts: { fontSize: number; align?: string; multiline?: boolean; placeholder?: string; onKey?: (e: KeyboardEvent) => boolean }, onCommit: (v: string) => void) {
  hideEditor(true);
  const ta = document.createElement("textarea");
  ta.className = "inline-editor";
  ta.value = value;
  ta.placeholder = opts.placeholder ?? "";
  const s = toScreen(rect);
  Object.assign(ta.style, {
    left: `${s.x}px`,
    top: `${s.y}px`,
    width: `${Math.max(60, s.w)}px`,
    height: `${Math.max(28, s.h)}px`,
    fontSize: `${opts.fontSize * S.view.z}px`,
    textAlign: opts.align ?? "left",
  });
  viewport.appendChild(ta);
  editor = ta;
  editorCommit = onCommit;
  const grow = () => {
    ta.style.height = "auto";
    ta.style.height = `${Math.max(Math.max(28, s.h), ta.scrollHeight)}px`;
  };
  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (opts.onKey?.(e)) return;
    // Ctrl+B / Ctrl+I: 選択範囲を太字・斜体の記法で囲む
    if ((e.ctrlKey || e.metaKey) && (e.code === "KeyB" || e.code === "KeyI")) {
      e.preventDefault();
      const mark = e.code === "KeyB" ? "**" : "*";
      const a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
      const sel = v.slice(a, b);
      if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length >= mark.length * 2) {
        ta.setRangeText(sel.slice(mark.length, -mark.length), a, b, "select");
      } else {
        ta.setRangeText(mark + sel + mark, a, b, sel ? "select" : "end");
        if (!sel) ta.setSelectionRange(a + mark.length, a + mark.length);
      }
      ta.dispatchEvent(new Event("input"));
      return;
    }
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey)) || (e.key === "Enter" && !opts.multiline && !e.shiftKey)) {
      e.preventDefault();
      hideEditor(true);
    }
  });
  ta.addEventListener("blur", () => hideEditor(true));
  grow();
  ta.focus();
  ta.select();
}

function hideEditor(save: boolean) {
  if (!editor) return;
  const ta = editor, cb = editorCommit;
  editor = null;
  editorCommit = null;
  editingId = null;
  ta.remove();
  if (save && cb) cb(ta.value);
  viewport.focus();
}

function editElement(id: string, at?: { clientX: number; clientY: number; target: EventTarget | null }) {
  const el = S.board.els.get(id);
  if (!el || el.locked) return;
  if (el.type !== "html") queueMicrotask(() => { if (editor) editingId = id; });
  const box = R.boxOf(id);
  if (!box) return;
  const done = (key: string, v: string, after?: () => void) => {
    if ((el[key] ?? "") === v) return after?.();
    commit(() => {
      el[key] = v;
      after?.();
    });
  };
  switch (el.type) {
    case "shape":
    case "note": {
      // 図のノード: Enter で兄弟、Tab で子を足して続けて書く（Shift+Enter で改行）
      const onKey = DG.rootIdOf(el)
        ? (e: KeyboardEvent) => {
            if (e.isComposing || (e.key !== "Tab" && (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey))) return false;
            e.preventDefault();
            hideEditor(true);
            diagramAdd(id, e.key === "Tab" ? "child" : "sibling");
            return true;
          }
        : undefined;
      return showEditor(box, el.text ?? "", { fontSize: textSize(el.size, 15), align: el.textAlign ?? (el.type === "shape" ? "center" : "left"), multiline: true, onKey }, (v) => done("text", v));
    }
    case "text":
      return showEditor({ ...box, w: Math.max(box.w, 120) }, el.text ?? "", { fontSize: textSize(el.size, 16), align: el.textAlign, multiline: true, placeholder: el.placeholder }, (v) => {
        if (!v.trim() && !el.placeholder) commit(() => removeIds([id]));
        else done("text", v);
      });
    case "container":
      return showEditor({ x: box.x, y: box.y - 30, w: box.w, h: 28 }, el.text ?? "", { fontSize: 16 }, (v) => done("text", v));
    case "arrow": {
      const pts = R.arrowPts.get(id) ?? [];
      const mid = pts.length ? pts[Math.floor(pts.length / 2)] : [0, 0];
      return showEditor({ x: mid[0] - 80, y: mid[1] - 14, w: 160, h: 28 }, el.label ?? "", { fontSize: 14, align: "center" }, (v) => {
        if (!v && el.label === undefined) return;
        commit(() => { if (v) el.label = v; else delete el.label; });
      });
    }
    case "link":
      return showEditor({ x: box.x, y: box.y, w: box.w, h: box.h }, el.title ?? "", { fontSize: 15 }, (v) => done("title", v));
    case "html":
      R.live.add(id);
      renderAll();
      return;
    case "table": {
      const td = (at?.target as HTMLElement | null)?.closest?.("td") as HTMLElement | null;
      if (!td) return;
      const rid = td.dataset.row!, cid = td.dataset.col!;
      const tr = td.getBoundingClientRect(), vr = viewport.getBoundingClientRect();
      const wb: Box = { x: (tr.left - vr.left - S.view.x) / S.view.z, y: (tr.top - vr.top - S.view.y) / S.view.z, w: tr.width / S.view.z, h: tr.height / S.view.z };
      return showEditor(wb, String(el.rows?.[rid]?.[cid] ?? ""), { fontSize: textSize(el.size, 15) }, (v) => {
        if (String(el.rows?.[rid]?.[cid] ?? "") === v) return;
        commit(() => { el.rows[rid][cid] = v; });
      });
    }
  }
}

// ---------------- ポインタ操作 ----------------

type ItemOrig = { x?: number; y?: number; w?: number; h?: number; wrap?: number; rotation: number; points?: number[]; from?: any; to?: any; raw: Box | null };

type Drag =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
  | { kind: "move"; start: Pt; orig: Map<string, ItemOrig>; pushed: boolean; mbox: Box | null; others: Box[]; dup: boolean }
  | { kind: "marquee"; start: Pt; add: boolean; base: Set<string> }
  | { kind: "resize"; id: string; handle: string; orig: El; raw: Box; pushed: boolean; others: Box[] }
  | { kind: "gresize"; handle: string; box: Box; orig: Map<string, ItemOrig>; pushed: boolean }
  | { kind: "rotate"; single: string | null; c: Pt; a0: number; orig: Map<string, ItemOrig>; pushed: boolean }
  | { kind: "end"; id: string; end: "from" | "to"; pushed: boolean }
  | { kind: "create"; tool: Tool; start: Pt; id: string | null }
  | { kind: "pen"; id: string; origin: Pt }
  | { kind: "arrow"; from: string | Pt; fromSide?: string; id: string | null; start: Pt }
  | { kind: "erase"; pushed: boolean }
  | { kind: "minimap" };

let drag: Drag | null = null;
let spaceDown = false;
const touches = new Map<number, Pt>();
let pinch: { d0: number; mid0: Pt; view0: { x: number; y: number; z: number } } | null = null;
let gesture: { z0: number } | null = null;

function hitElement(t: EventTarget | null): El | null {
  const d = (t as HTMLElement | null)?.closest?.(".el") as HTMLElement | null;
  if (!d || !world.contains(d)) return null;
  return S.board.els.get(d.dataset.id ?? "") ?? null;
}

/** ポインタ位置の下にある（矢印・ペン線以外の）要素 */
function elementAt(clientX: number, clientY: number, exclude?: string): El | null {
  for (const node of document.elementsFromPoint(clientX, clientY)) {
    const d = (node as HTMLElement).closest?.(".el") as HTMLElement | null;
    if (!d || !world.contains(d) || d.dataset.id === exclude) continue;
    const el = S.board.els.get(d.dataset.id ?? "");
    if (el && el.type !== "arrow" && el.type !== "stroke" && el.type !== "sticker") return el;
  }
  return null;
}

function origOf(id: string): ItemOrig {
  const m = S.board.els.get(id)!;
  return {
    x: m.x, y: m.y, w: m.w, h: m.h, wrap: m.wrap, rotation: rotOf(m),
    points: Array.isArray(m.points) ? [...m.points] : undefined,
    from: structuredClone(m.from), to: structuredClone(m.to), raw: R.rawBox(id),
  };
}

/** 吸着の相手になる箱（動かしているもの以外、画面の近く） */
function snapCandidates(exclude: Set<string>): Box[] {
  const r = viewport.getBoundingClientRect();
  const vw: Box = { x: -S.view.x / S.view.z - r.width / S.view.z, y: -S.view.y / S.view.z - r.height / S.view.z, w: (r.width * 3) / S.view.z, h: (r.height * 3) / S.view.z };
  const out: Box[] = [];
  for (const el of R.visible()) {
    if (exclude.has(el.id) || el.type === "arrow" || el.type === "stroke" || el.type === "sticker") continue;
    const b = R.boxOf(el.id);
    if (b && intersects(b, vw)) out.push(b);
  }
  return out;
}

function capture(e: PointerEvent) {
  try { viewport.setPointerCapture(e.pointerId); } catch {}
}

function startPinch() {
  const [a, b] = [...touches.values()];
  pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]), mid0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], view0: { ...S.view } };
  drag = null;
  S.guides = null;
  marqueeEl.hidden = true;
}

viewport.addEventListener("pointerdown", (e) => {
  if (editor && e.target === editor) return;
  if ((e.target as HTMLElement).closest?.("#hud")) return;
  hideEditor(true);
  closeMenu();
  viewport.focus();
  cancelAnimationFrame(viewAnim);
  if (e.pointerType === "touch") {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) return startPinch();
    if (touches.size > 2) return;
  }
  const [wx, wy] = toWorld(e.clientX, e.clientY);

  if (S.tool === "laser" || P.laser) {
    laserAdd(e.clientX, e.clientY);
    if (e.button === 0) return;
  }

  if (e.button === 1 || spaceDown || S.tool === "hand" || (S.play && !hitElement(e.target) && !P.laser)) {
    drag = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y };
    capture(e);
    viewport.classList.add("panning");
    return;
  }
  if (e.button !== 0) return;

  if (S.play) {
    const el = hitElement(e.target);
    const link = (e.target as HTMLElement).closest?.("[data-href]") as HTMLElement | null;
    if (link) io.openUrl(link.dataset.href!);
    else if (el?.href) io.openUrl(el.href);
    return;
  }

  // 埋め込みを操作中なら、外側をクリックで終わる
  if (R.live.size) {
    const el = hitElement(e.target);
    if (!el || !R.live.has(el.id)) {
      R.live.clear();
      renderAll();
    }
  }

  const t = e.target as HTMLElement;
  const plus = t.closest?.(".plus") as HTMLElement | null;
  if (plus) return quickAdd(plus.dataset.id!, plus.dataset.plus as Side);
  const conn = t.closest?.(".conn") as HTMLElement | null;
  if (conn) {
    drag = { kind: "arrow", from: conn.dataset.id!, fromSide: conn.dataset.conn, id: null, start: [wx, wy] };
    capture(e);
    return;
  }
  const handle = t.closest?.(".handle") as HTMLElement | null;
  if (handle) {
    capture(e);
    if (handle.dataset.end) {
      drag = { kind: "end", id: handle.dataset.id!, end: handle.dataset.end as "from" | "to", pushed: false };
    } else if (handle.dataset.rot) {
      const single = handle.dataset.rot === "group" ? null : handle.dataset.rot;
      const ids = single ? [single] : [...movingSet()];
      const orig = new Map(ids.filter((id) => S.board.els.has(id)).map((id) => [id, origOf(id)] as const));
      const u = single ? R.rawBox(single)! : boxUnion([...orig.keys()].map((id) => R.boxOf(id)).filter((b): b is Box => !!b))!;
      const c: Pt = [u.x + u.w / 2, u.y + u.h / 2];
      drag = { kind: "rotate", single, c, a0: Math.atan2(wy - c[1], wx - c[0]), orig, pushed: false };
    } else if (handle.dataset.group) {
      const ids = [...movingSet()];
      const orig = new Map(ids.map((id) => [id, origOf(id)] as const));
      const box = boxUnion(ids.map((id) => R.boxOf(id)).filter((b): b is Box => !!b))!;
      drag = { kind: "gresize", handle: handle.dataset.handle!, box, orig, pushed: false };
    } else {
      const id = handle.dataset.id!;
      drag = { kind: "resize", id, handle: handle.dataset.handle!, orig: structuredClone(S.board.els.get(id)!), raw: R.rawBox(id)!, pushed: false, others: snapCandidates(new Set([id])) };
    }
    drawOverlay();
    return;
  }

  if (S.tool === "eraser") {
    drag = { kind: "erase", pushed: false };
    capture(e);
    eraseAt(e.clientX, e.clientY);
    return;
  }

  if (S.tool === "pen") {
    const [id] = nextId(S.board);
    pushHistory();
    addElements([{ id, type: "stroke", x: Math.round(wx), y: Math.round(wy), points: [0, 0], color: S.penColor, width: 4 }]);
    drag = { kind: "pen", id, origin: [Math.round(wx), Math.round(wy)] };
    capture(e);
    markDirty();
    renderAll();
    return;
  }

  if (S.tool === "arrow") {
    const el = elementAt(e.clientX, e.clientY);
    drag = { kind: "arrow", from: el ? el.id : [Math.round(wx), Math.round(wy)], id: null, start: [wx, wy] };
    capture(e);
    return;
  }

  if (S.tool !== "select") {
    drag = { kind: "create", tool: S.tool, start: [wx, wy], id: null };
    capture(e);
    return;
  }

  const el = hitElement(e.target);
  if (el) {
    // Ctrl/⌘ + クリックでリンクを開く
    if (e.metaKey || e.ctrlKey) {
      const link = (e.target as HTMLElement).closest?.("[data-href]") as HTMLElement | null;
      if (link) return void io.openUrl(link.dataset.href!);
    }
    const mates = e.altKey ? [el.id] : groupMates(el.id);
    if (e.shiftKey) {
      if (S.sel.has(el.id)) for (const m of mates) S.sel.delete(m);
      else for (const m of mates) S.sel.add(m);
      drawOverlay();
      drawProps();
    } else if (!S.sel.has(el.id)) select(mates);
    const ids = movingSet();
    const orig = new Map([...ids].map((id) => [id, origOf(id)] as const));
    const mbox = boxUnion([...ids].map((id) => R.boxOf(id)).filter((b): b is Box => !!b));
    drag = { kind: "move", start: [wx, wy], orig, pushed: false, mbox, others: snapCandidates(ids), dup: false };
    capture(e);
    return;
  }

  drag = { kind: "marquee", start: [e.clientX, e.clientY], add: e.shiftKey, base: new Set(e.shiftKey ? S.sel : []) };
  if (!e.shiftKey) select([]);
  capture(e);
});

viewport.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" && touches.has(e.pointerId)) {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && touches.size === 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const r = viewport.getBoundingClientRect();
      const z = Math.min(ZMAX, Math.max(ZMIN, (pinch.view0.z * d) / Math.max(pinch.d0, 1)));
      const wx = (pinch.mid0[0] - r.left - pinch.view0.x) / pinch.view0.z, wy = (pinch.mid0[1] - r.top - pinch.view0.y) / pinch.view0.z;
      S.view = { z, x: mid[0] - r.left - wx * z, y: mid[1] - r.top - wy * z };
      applyView();
      drawOverlay();
      return;
    }
  }
  if (S.tool === "laser" || P.laser) laserAdd(e.clientX, e.clientY);
  if (!drag) {
    // カーソルが乗っている要素（接続点の表示用）
    if (S.tool === "select" && !S.play && e.pointerType !== "touch") {
      const t = e.target as HTMLElement;
      if (t.closest?.(".conn, .plus, .handle")) return;
      const el = hitElement(t);
      const id = el && CONNECTABLE.has(el.type) ? el.id : null;
      if (id !== S.hover) {
        S.hover = id;
        drawOverlay();
      }
    }
    return;
  }
  const [wx, wy] = toWorld(e.clientX, e.clientY);
  const noSnap = e.ctrlKey || e.metaKey;
  switch (drag.kind) {
    case "pan":
      S.view.x = drag.vx + e.clientX - drag.sx;
      S.view.y = drag.vy + e.clientY - drag.sy;
      applyView();
      drawOverlay();
      break;
    case "move": {
      let dx = wx - drag.start[0], dy = wy - drag.start[1];
      if (!drag.pushed) {
        if (Math.hypot(dx, dy) * S.view.z < 3) return;
        pushHistory();
        drag.pushed = true;
        if (e.altKey) {
          // Alt+ドラッグで複製して、複製のほうを動かす
          const map = duplicateIds([...drag.orig.keys()]);
          drag.orig = new Map([...drag.orig].map(([id, o]) => [map.get(id)!, o] as const).filter(([id]) => !!id));
          S.sel = new Set([...S.sel].map((id) => map.get(id)).filter((x): x is string => !!x));
          drag.dup = true;
          R.render();
        }
      }
      S.guides = null;
      if (drag.mbox && !noSnap) {
        const mb = drag.mbox;
        if (settings.snapGrid) {
          dx = toGrid(mb.x + dx) - mb.x;
          dy = toGrid(mb.y + dy) - mb.y;
        } else if (settings.guides) {
          const r = snapMove({ x: mb.x + dx, y: mb.y + dy, w: mb.w, h: mb.h }, drag.others, 6 / S.view.z);
          dx += r.dx;
          dy += r.dy;
          S.guides = r.guides;
        }
      }
      dx = Math.round(dx);
      dy = Math.round(dy);
      for (const [id, o] of drag.orig) {
        const el = S.board.els.get(id);
        if (!el) continue;
        if (el.type === "arrow") {
          if (Array.isArray(o.from)) el.from = [o.from[0] + dx, o.from[1] + dy];
          if (Array.isArray(o.to)) el.to = [o.to[0] + dx, o.to[1] + dy];
        } else {
          if (typeof o.x === "number") el.x = o.x + dx;
          if (typeof o.y === "number") el.y = o.y + dy;
        }
      }
      diagramDragHint(drag);
      markDirty();
      R.render();
      drawOverlay();
      break;
    }
    case "marquee": {
      const r = viewport.getBoundingClientRect();
      const x1 = Math.min(drag.start[0], e.clientX) - r.left, y1 = Math.min(drag.start[1], e.clientY) - r.top;
      const w = Math.abs(e.clientX - drag.start[0]), h = Math.abs(e.clientY - drag.start[1]);
      marqueeEl.hidden = false;
      Object.assign(marqueeEl.style, { left: `${x1}px`, top: `${y1}px`, width: `${w}px`, height: `${h}px` });
      const wb: Box = { x: (x1 - S.view.x) / S.view.z, y: (y1 - S.view.y) / S.view.z, w: w / S.view.z, h: h / S.view.z };
      S.sel = new Set(drag.base);
      for (const el of R.visible()) {
        const b = R.boxOf(el.id);
        if (!b) continue;
        // セクションは丸ごと囲んだときだけ、他は触れたら
        if (el.type === "container" ? contains(wb, b) : intersects(wb, b)) S.sel.add(el.id);
      }
      drawOverlay();
      break;
    }
    case "resize":
      doResize(drag, wx, wy, e.shiftKey, noSnap);
      break;
    case "gresize":
      doGroupResize(drag, wx, wy, e.shiftKey);
      break;
    case "rotate": {
      if (!drag.pushed) {
        pushHistory();
        drag.pushed = true;
      }
      let delta = ((Math.atan2(wy - drag.c[1], wx - drag.c[0]) - drag.a0) * 180) / Math.PI;
      if (drag.single) {
        const base = drag.orig.get(drag.single)!.rotation;
        let a = base + delta;
        if (e.shiftKey) a = Math.round(a / 15) * 15;
        else { const near = Math.round(a / 90) * 90; if (Math.abs(a - near) < 4) a = near; }
        delta = a - base;
      } else if (e.shiftKey) delta = Math.round(delta / 15) * 15;
      applyRotation(drag.orig, drag.c, delta);
      showTip(e.clientX, e.clientY, `${Math.round(normDeg(drag.single ? drag.orig.get(drag.single)!.rotation + delta : delta))}°`);
      markDirty();
      R.render();
      drawOverlay();
      break;
    }
    case "end": {
      const el = S.board.els.get(drag.id);
      if (!el) return;
      if (!drag.pushed) {
        pushHistory();
        drag.pushed = true;
      }
      el[drag.end] = [Math.round(wx), Math.round(wy)];
      delete el[drag.end + "Side"];
      delete el.bends;
      markDirty();
      R.render();
      drawOverlay();
      break;
    }
    case "create": {
      const [sx, sy] = drag.start;
      if (!drag.id) {
        if (Math.hypot(wx - sx, wy - sy) * S.view.z < 4) return;
        drag.id = createAt(drag.tool, sx, sy, 10, 10);
      }
      const el = S.board.els.get(drag.id!);
      if (!el) return;
      let x2 = wx, y2 = wy;
      if (settings.snapGrid && !noSnap) { x2 = toGrid(x2); y2 = toGrid(y2); }
      el.x = Math.round(Math.min(sx, x2));
      el.y = Math.round(Math.min(sy, y2));
      if (el.type === "text") el.wrap = Math.max(40, Math.round(Math.abs(x2 - sx)));
      else {
        el.w = Math.max(20, Math.round(Math.abs(x2 - sx)));
        el.h = Math.max(20, Math.round(Math.abs(y2 - sy)));
        if (e.shiftKey) el.w = el.h = Math.max(el.w, el.h);
      }
      R.render();
      drawOverlay();
      break;
    }
    case "pen": {
      const el = S.board.els.get(drag.id)!;
      const px = Math.round(wx - drag.origin[0]), py = Math.round(wy - drag.origin[1]);
      const pts = el.points as number[];
      const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
      if (Math.hypot(px - lx, py - ly) * S.view.z < 4) return;
      if (pts.length < 8000) pts.push(px, py);
      R.render();
      break;
    }
    case "arrow": {
      if (!drag.id) {
        if (Math.hypot(wx - drag.start[0], wy - drag.start[1]) * S.view.z < 6) return;
        const [id] = nextId(S.board);
        pushHistory();
        const a: El = { id, type: "arrow", from: drag.from, to: [Math.round(wx), Math.round(wy)] };
        if (drag.fromSide) a.fromSide = drag.fromSide;
        addElements([a]);
        drag.id = id;
        S.hover = null;
        markDirty();
      }
      const el = S.board.els.get(drag.id)!;
      const tgt = elementAt(e.clientX, e.clientY, drag.id);
      el.to = tgt && tgt.id !== el.from ? tgt.id : [Math.round(wx), Math.round(wy)];
      R.render();
      drawOverlay();
      break;
    }
    case "erase":
      eraseAt(e.clientX, e.clientY);
      break;
  }
});

function endPointer(e: PointerEvent) {
  if (e.pointerType === "touch") {
    touches.delete(e.pointerId);
    if (pinch) {
      if (touches.size < 2) pinch = null;
      return;
    }
  }
  const d = drag;
  drag = null;
  S.guides = null;
  hideTip();
  viewport.classList.remove("panning");
  marqueeEl.hidden = true;
  if (!d) return;
  switch (d.kind) {
    case "end": {
      const el = S.board.els.get(d.id);
      if (!el) break;
      const tgt = elementAt(e.clientX, e.clientY, d.id);
      const other = d.end === "from" ? el.to : el.from;
      if (tgt && tgt.id !== other) el[d.end] = tgt.id;
      renderAll();
      break;
    }
    case "create": {
      if (!d.id) {
        const id = createAt(d.tool, d.start[0], d.start[1]);
        if (!id) break;
        d.id = id;
      }
      S.tool = "select";
      select([d.id]);
      renderAll();
      const el = S.board.els.get(d.id);
      if (el && ["shape", "text", "container"].includes(el.type)) editElement(d.id);
      break;
    }
    case "arrow": {
      if (!d.id) {
        renderAll();
        break;
      }
      const a = S.board.els.get(d.id)!;
      const src = typeof a.from === "string" ? S.board.els.get(a.from) : null;
      // 接続点から何もない所へ引いたら、同じ形のブロックを作ってつなぐ
      if (Array.isArray(a.to) && d.fromSide && src && (src.type === "shape" || src.type === "note")) {
        const nb = cloneShapeAt(src, a.to as Pt);
        a.to = nb.id;
        S.board.els.set(nb.id, nb);
        insertOrder(nb);
        S.tool = "select";
        select([nb.id]);
        renderAll();
        editElement(nb.id);
        break;
      }
      select([d.id]);
      S.tool = "select";
      renderAll();
      break;
    }
    case "move":
      if (d.dup) toast("複製しました");
      else diagramDrop(d);
      renderAll();
      break;
    default:
      renderAll();
  }
}
viewport.addEventListener("pointerup", endPointer);
viewport.addEventListener("pointercancel", endPointer);
viewport.addEventListener("pointerleave", () => {
  if (S.hover && !drag) {
    S.hover = null;
    drawOverlay();
  }
});

/** 角度のヒント */
function showTip(cx: number, cy: number, text: string) {
  const t = $("#tip");
  const r = viewport.getBoundingClientRect();
  t.hidden = false;
  t.textContent = text;
  t.style.left = `${cx - r.left + 14}px`;
  t.style.top = `${cy - r.top + 14}px`;
}
function hideTip() {
  $("#tip").hidden = true;
}

function createAt(tool: Tool, x: number, y: number, w?: number, h?: number): string | null {
  const [id] = nextId(S.board);
  let el: El;
  let X = Math.round(x), Y = Math.round(y);
  if (settings.snapGrid) { X = toGrid(X); Y = toGrid(Y); }
  switch (tool) {
    case "sticky":
      el = { id, type: "shape", kind: "rounded", x: X, y: Y, w: w ?? 200, h: h ?? 140, color: "yellow", text: "" };
      break;
    case "rect":
      el = { id, type: "shape", kind: "rounded", x: X, y: Y, w: w ?? 200, h: h ?? 100, color: S.fillColor, text: "" };
      break;
    case "ellipse":
      el = { id, type: "shape", kind: "ellipse", x: X, y: Y, w: w ?? 180, h: h ?? 120, color: S.fillColor, text: "" };
      break;
    case "diamond":
      el = { id, type: "shape", kind: "diamond", x: X, y: Y, w: w ?? 180, h: h ?? 130, color: S.fillColor, text: "" };
      break;
    case "section":
      el = { id, type: "container", x: X, y: Y, w: w ?? 600, h: h ?? 400, text: "セクション" };
      break;
    case "text":
      el = { id, type: "text", x: X, y: Y, text: "", wrap: w ? undefined : 320 };
      if (!w) delete el.wrap;
      break;
    default:
      return null;
  }
  pushHistory();
  addElements([el]);
  markDirty();
  R.render();
  return id;
}

/** 回転を考えたリサイズ（回転していなければ端を吸着） */
function doResize(d: Extract<Drag, { kind: "resize" }>, wx: number, wy: number, keepRatio: boolean, noSnap: boolean) {
  const el = S.board.els.get(d.id);
  if (!el) return;
  if (!d.pushed) {
    pushHistory();
    d.pushed = true;
  }
  const o = d.orig, b = d.raw, hd = d.handle;
  const rot = rotOf(o);
  const c: Pt = [b.x + b.w / 2, b.y + b.h / 2];
  const [lx, ly] = rotatePt([wx, wy], c, -rot);
  let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
  if (hd.includes("w")) x1 = Math.min(lx, x2 - 20);
  if (hd.includes("e")) x2 = Math.max(lx, x1 + 20);
  if (hd.includes("n")) y1 = Math.min(ly, y2 - 20);
  if (hd.includes("s")) y2 = Math.max(ly, y1 + 20);
  S.guides = null;
  if (!rot && !noSnap) {
    if (settings.snapGrid) {
      if (hd.includes("w")) x1 = toGrid(x1);
      if (hd.includes("e")) x2 = toGrid(x2);
      if (hd.includes("n")) y1 = toGrid(y1);
      if (hd.includes("s")) y2 = toGrid(y2);
    } else if (settings.guides) {
      const th = 6 / S.view.z;
      const xs = d.others.flatMap((q) => [q.x, q.x + q.w / 2, q.x + q.w]);
      const ys = d.others.flatMap((q) => [q.y, q.y + q.h / 2, q.y + q.h]);
      const sv = (v: number, lines: number[]) => snapValue(v, lines, th) ?? v;
      if (hd.includes("w")) x1 = sv(x1, xs);
      if (hd.includes("e")) x2 = sv(x2, xs);
      if (hd.includes("n")) y1 = sv(y1, ys);
      if (hd.includes("s")) y2 = sv(y2, ys);
      S.guides = linesFor({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, d.others);
    }
  }
  const imageRatio = el.type === "image" && typeof el.sketch !== "string" && hd.length === 2;
  if ((keepRatio || imageRatio || el.type === "sticker") && hd.length === 2 && b.h > 0) {
    const ratio = b.w / b.h;
    const nw = x2 - x1, nh = y2 - y1;
    if (nw / nh > ratio) {
      const w2 = nh * ratio;
      if (hd.includes("w")) x1 = x2 - w2; else x2 = x1 + w2;
    } else {
      const h2 = nw / ratio;
      if (hd.includes("n")) y1 = y2 - h2; else y2 = y1 + h2;
    }
  }
  if (rot) {
    // 動かさない側（反対の角・辺）が画面上で止まるように、全体をずらす
    const ax = hd.includes("w") ? x2 : hd.includes("e") ? x1 : (x1 + x2) / 2;
    const ay = hd.includes("n") ? y2 : hd.includes("s") ? y1 : (y1 + y2) / 2;
    const before = rotatePt([ax, ay], c, rot);
    const after = rotatePt([ax, ay], [(x1 + x2) / 2, (y1 + y2) / 2], rot);
    const sx = before[0] - after[0], sy = before[1] - after[1];
    x1 += sx; x2 += sx; y1 += sy; y2 += sy;
  }
  const nw = Math.round(x2 - x1), nh = Math.round(y2 - y1);
  switch (el.type) {
    case "text":
      el.x = Math.round(x1);
      el.y = Math.round(y1);
      el.wrap = nw;
      break;
    case "stroke": {
      const sx = nw / Math.max(1, b.w), sy = nh / Math.max(1, b.h);
      const pts = (o.points as number[]).map((v, i) => (i % 2 === 0 ? ((o.x ?? 0) + v - b.x) * sx + x1 : ((o.y ?? 0) + v - b.y) * sy + y1));
      el.x = Math.round(x1);
      el.y = Math.round(y1);
      el.points = pts.map((v, i) => Math.round(v - (i % 2 === 0 ? el.x! : el.y!)));
      break;
    }
    case "image":
      el.x = Math.round(x1);
      el.w = nw;
      el.y = Math.round(y1);
      if (typeof el.sketch !== "string") el.h = nh;
      break;
    case "sticker":
      el.w = nw;
      break;
    default:
      el.x = Math.round(x1);
      el.y = Math.round(y1);
      el.w = nw;
      el.h = nh;
  }
  markDirty();
  R.render();
  drawOverlay();
}

/** 複数選択をまとめて拡大縮小 */
function doGroupResize(d: Extract<Drag, { kind: "gresize" }>, wx: number, wy: number, keepRatio: boolean) {
  if (!d.pushed) {
    pushHistory();
    d.pushed = true;
  }
  const u = d.box, hd = d.handle;
  let x1 = u.x, y1 = u.y, x2 = u.x + u.w, y2 = u.y + u.h;
  if (hd.includes("w")) x1 = Math.min(wx, x2 - 20);
  if (hd.includes("e")) x2 = Math.max(wx, x1 + 20);
  if (hd.includes("n")) y1 = Math.min(wy, y2 - 20);
  if (hd.includes("s")) y2 = Math.max(wy, y1 + 20);
  let sx = (x2 - x1) / Math.max(1, u.w), sy = (y2 - y1) / Math.max(1, u.h);
  if (hd.length === 1) { if (hd === "n" || hd === "s") sx = keepRatio ? sy : 1; else sy = keepRatio ? sx : 1; }
  else if (keepRatio) { const s = Math.max(sx, sy); sx = sy = s; }
  const ox = hd.includes("w") ? u.x + u.w : u.x, oy = hd.includes("n") ? u.y + u.h : u.y;
  const map = (p: Pt): Pt => [ox + (p[0] - ox) * sx, oy + (p[1] - oy) * sy];
  for (const [id, o] of d.orig) {
    const el = S.board.els.get(id);
    if (!el) continue;
    if (el.type === "arrow") {
      if (Array.isArray(o.from)) el.from = map(o.from as Pt).map(Math.round);
      if (Array.isArray(o.to)) el.to = map(o.to as Pt).map(Math.round);
      continue;
    }
    const rb = o.raw;
    if (!rb || typeof o.x !== "number") continue;
    const [ncx, ncy] = map([rb.x + rb.w / 2, rb.y + rb.h / 2]);
    const resizable = ["shape", "container", "note", "html"].includes(el.type) || (el.type === "image" && typeof el.sketch !== "string");
    if (el.type === "stroke") {
      el.x = Math.round(map([o.x ?? 0, 0])[0]);
      el.y = Math.round(map([0, o.y ?? 0])[1]);
      el.points = o.points!.map((v, i) => Math.round(i % 2 === 0 ? map([(o.x ?? 0) + v, 0])[0] - el.x! : map([0, (o.y ?? 0) + v])[1] - el.y!));
    } else if (resizable) {
      el.w = Math.max(10, Math.round((o.w ?? rb.w) * sx));
      el.h = Math.max(10, Math.round((o.h ?? rb.h) * sy));
      el.x = Math.round(ncx - el.w / 2);
      el.y = Math.round(ncy - el.h / 2);
    } else {
      if (el.type === "text" && o.wrap) el.wrap = Math.max(40, Math.round(o.wrap * sx));
      if (el.type === "image") el.w = Math.max(40, Math.round((o.w ?? rb.w) * sx));
      el.x = Math.round((o.x ?? 0) + ncx - (rb.x + rb.w / 2) - (el.type === "text" && o.wrap ? ((el.wrap - o.wrap) / 2) : 0));
      el.y = Math.round((o.y ?? 0) + ncy - (rb.y + rb.h / 2));
    }
  }
  markDirty();
  R.render();
  drawOverlay();
}

/** 中心 c のまわりに delta 度回す（1 つならその場で回転） */
function applyRotation(orig: Map<string, ItemOrig>, c: Pt, delta: number) {
  for (const [id, o] of orig) {
    const el = S.board.els.get(id);
    if (!el) continue;
    if (el.type === "arrow") {
      if (Array.isArray(o.from)) el.from = rotatePt(o.from as Pt, c, delta).map(Math.round);
      if (Array.isArray(o.to)) el.to = rotatePt(o.to as Pt, c, delta).map(Math.round);
      continue;
    }
    const rb = o.raw;
    if (!rb || typeof o.x !== "number") continue;
    const oc: Pt = [rb.x + rb.w / 2, rb.y + rb.h / 2];
    const nc = rotatePt(oc, c, delta);
    el.x = Math.round((o.x ?? 0) + nc[0] - oc[0]);
    el.y = Math.round((o.y ?? 0) + nc[1] - oc[1]);
    const r = normDeg(o.rotation + delta);
    if (r) el.rotation = r;
    else delete el.rotation;
  }
}

viewport.addEventListener("dblclick", (e) => {
  if (S.play) return;
  if ((e.target as HTMLElement).closest?.("#hud")) return;
  // pointer capture のせいで e.target は viewport になるので、位置から引き直す
  const target = document.elementFromPoint(e.clientX, e.clientY);
  const el = hitElement(target);
  if (el) return editElement(el.id, { clientX: e.clientX, clientY: e.clientY, target });
  if (S.tool === "select") {
    const [wx, wy] = toWorld(e.clientX, e.clientY);
    const id = createAt("text", wx, wy - 12);
    if (id) {
      select([id]);
      renderAll();
      editElement(id);
    }
  }
});

viewport.addEventListener(
  "wheel",
  (e) => {
    if ((e.target as HTMLElement).closest?.(".inline-editor, #hud")) return;
    e.preventDefault();
    if (gesture) return; // WebKit のピンチ中は gesture イベントで処理する
    cancelAnimationFrame(viewAnim);
    const r = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
    } else {
      const k = e.deltaMode === 1 ? 16 : 1;
      S.view.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k;
      S.view.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
      applyView();
      drawOverlay();
      hideEditor(true);
    }
  },
  { passive: false },
);

// macOS（WKWebView）のトラックパッドのピンチ
viewport.addEventListener("gesturestart", (e: any) => {
  e.preventDefault();
  gesture = { z0: S.view.z };
});
viewport.addEventListener("gesturechange", (e: any) => {
  e.preventDefault();
  if (!gesture) return;
  const r = viewport.getBoundingClientRect();
  zoomTo(gesture.z0 * e.scale, e.clientX - r.left, e.clientY - r.top);
});
viewport.addEventListener("gestureend", (e: any) => {
  e.preventDefault();
  gesture = null;
});

// ---------------- キーボード ----------------

const SIDE_KEYS: Record<string, Side> = { ArrowUp: "top", ArrowRight: "right", ArrowDown: "bottom", ArrowLeft: "left" };

window.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, select")) {
    if (e.key === "Escape" && t.closest("#search")) closeSearch();
    return;
  }
  if (menuEl && e.key === "Escape") return closeMenu();
  if (!$("#help").hidden) {
    if (e.key === "Escape" || e.key === "?") toggleHelp(false);
    return;
  }
  if (P.on) return presentKey(e);
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  const code = e.code;
  if (k === " ") {
    spaceDown = true;
    viewport.classList.add("grab");
    e.preventDefault();
    return;
  }
  if (mod && k === "s") { e.preventDefault(); return void cmdSave(e.shiftKey); }
  if (mod && k === "o" && !e.shiftKey) { e.preventDefault(); return void cmdOpen(); }
  if (mod && k === "z") { e.preventDefault(); return e.shiftKey ? undoRedo(S.redo, S.undo) : undoRedo(S.undo, S.redo); }
  if (mod && k === "y") { e.preventDefault(); return undoRedo(S.redo, S.undo); }
  if (mod && k === "f") { e.preventDefault(); return openSearch(); }
  if (mod && (k === "=" || k === "+" || code === "Equal" || code === "NumpadAdd")) { e.preventDefault(); return zoomStep(1); }
  if (mod && (k === "-" || code === "Minus" || code === "NumpadSubtract")) { e.preventDefault(); return zoomStep(-1); }
  if (mod && k === "0") { e.preventDefault(); return fit(true); }
  if (e.key === "F5") { e.preventDefault(); return startPresentation(); }
  if (S.play) {
    if (k === "escape") togglePlay(false);
    if (k === "l") toggleLaserTool();
    return;
  }
  if (mod && e.altKey && code === "KeyC") { e.preventDefault(); return copyStyle(); }
  if (mod && e.altKey && code === "KeyV") { e.preventDefault(); return pasteStyle(); }
  if (mod && e.shiftKey && code === "KeyO") { e.preventDefault(); return toggleOutline(); }
  if (mod && SIDE_KEYS[e.key] && S.sel.size === 1) { e.preventDefault(); return quickAdd([...S.sel][0], SIDE_KEYS[e.key]); }
  if (mod && k === "a") { e.preventDefault(); return select(R.visible().map((x) => x.id)); }
  if (mod && k === "c") { copySel(); return; }
  if (mod && k === "x") { copySel(); cmdDelete(); return; }
  if (mod && k === "d") { e.preventDefault(); return cmdDuplicate(); }
  if (mod && k === "g") { e.preventDefault(); return cmdGroup(!e.shiftKey); }
  if (e.altKey && !mod) {
    const al: Record<string, () => void> = {
      KeyA: () => alignSel("left"), KeyD: () => alignSel("right"), KeyW: () => alignSel("top"), KeyS: () => alignSel("bottom"),
      KeyH: () => (e.shiftKey ? distributeSel("h") : alignSel("hcenter")), KeyV: () => (e.shiftKey ? distributeSel("v") : alignSel("vcenter")),
    };
    if (al[code]) { e.preventDefault(); return al[code](); }
  }
  if (mod) return;
  if (k === "delete" || k === "backspace") { e.preventDefault(); return cmdDelete(); }
  if (k === "escape") { S.tool = "select"; R.live.clear(); select([]); return renderAll(); }
  if (e.shiftKey && code === "Digit1") return fit(true);
  if (e.shiftKey && code === "Digit2") return fitSelection();
  if (e.shiftKey && code === "Digit0") return zoomTo(1, undefined, undefined, true);
  if (e.key === "?") return toggleHelp(true);
  if (k === "]") return cmdOrder(true);
  if (k === "[") return cmdOrder(false);
  if (S.sel.size === 1 && DG.rootIdOf(S.board.els.get([...S.sel][0]))) {
    const id = [...S.sel][0];
    if (e.key === "Tab") { e.preventDefault(); return diagramAdd(id, "child"); }
    if (k === "enter" && !e.shiftKey) { e.preventDefault(); return diagramAdd(id, "sibling"); }
    if (e.key === "F2" || (k === "enter" && e.shiftKey)) { e.preventDefault(); return editElement(id); }
    if (e.altKey && (k === "arrowup" || k === "arrowdown")) {
      e.preventDefault();
      const dir = k === "arrowup" ? -1 : 1;
      pushHistory();
      if (DG.reorder(S.board, id, dir)) { markDirty(); renderAll(); } else S.undo.pop();
      return;
    }
  }
  if (k === "enter" && S.sel.size === 1) { e.preventDefault(); return editElement([...S.sel][0]); }
  const arrows: Record<string, Pt> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
  if (arrows[k] && S.sel.size) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const ids = movingSet();
    return commit(() => {
      for (const id of ids) {
        const el = S.board.els.get(id)!;
        if (el.type === "arrow") {
          for (const end of ["from", "to"]) if (Array.isArray(el[end])) el[end] = [el[end][0] + arrows[k][0] * step, el[end][1] + arrows[k][1] * step];
        } else if (typeof el.x === "number") {
          el.x += arrows[k][0] * step;
          el.y = (el.y ?? 0) + arrows[k][1] * step;
        }
      }
    });
  }
  const toolKeys: Record<string, Tool> = { v: "select", h: "hand", n: "sticky", r: "rect", o: "ellipse", d: "diamond", t: "text", f: "section", a: "arrow", p: "pen", e: "eraser", l: "laser" };
  if (toolKeys[k] && !e.shiftKey && !e.altKey) { setTool(toolKeys[k]); return; }
});
window.addEventListener("keyup", (e) => {
  if (e.key === " ") {
    spaceDown = false;
    viewport.classList.remove("grab");
  }
});

// ---------------- クリップボード・ドロップ ----------------

const CLIP_MARK = "claude-whiteboard-clip";

function copySel() {
  const ids = movingSet();
  // 両端がコピーに含まれる矢印も一緒に
  for (const e of S.board.els.values()) if (e.type === "arrow" && ids.has(e.from) && ids.has(e.to)) ids.add(e.id);
  for (const id of S.sel) ids.add(id);
  const els = S.board.order.filter((id) => ids.has(id)).map((id) => structuredClone(S.board.els.get(id)!));
  if (!els.length) return;
  S.clipboard = els;
  const assets: Record<string, string> = {};
  const json = JSON.stringify(els);
  for (const [k, v] of Object.entries(S.board.assets)) if (json.includes(k)) assets[k] = v;
  navigator.clipboard?.writeText(JSON.stringify({ [CLIP_MARK]: 1, els, assets })).catch(() => {});
}

document.addEventListener("paste", async (e) => {
  if ((e.target as HTMLElement).closest?.("input, textarea")) return;
  if (S.play) return;
  const items = e.clipboardData;
  if (!items) return;
  const file = [...items.files].find((f) => f.type.startsWith("image/"));
  if (file) {
    e.preventDefault();
    return void insertImage(file, centerWorld());
  }
  const text = items.getData("text/plain");
  if (text) {
    try {
      const j = JSON.parse(text);
      if (j && j[CLIP_MARK] && Array.isArray(j.els)) {
        e.preventDefault();
        Object.assign(S.board.assets, j.assets ?? {});
        return pasteEls(j.els);
      }
      if (j && (j.format === "claude-whiteboard" || j["board/meta"] || j.docs)) {
        e.preventDefault();
        return openText(text, null);
      }
    } catch {}
    e.preventDefault();
    // 図のノードを選んでいるときは、行ごとに子として足す（字下げで階層）
    const sel1 = S.sel.size === 1 ? [...S.sel][0] : null;
    if (sel1 && DG.rootIdOf(S.board.els.get(sel1)) && diagramAddOutline(sel1, text)) return;
    const [x, y] = centerWorld();
    const [id] = nextId(S.board);
    commit(() => {
      addElements([{ id, type: "text", x: Math.round(x), y: Math.round(y), text: text.slice(0, 4000), wrap: 360 }]);
      select([id]);
    });
    return;
  }
  if (S.clipboard) pasteEls(structuredClone(S.clipboard));
});

function centerWorld(): Pt {
  const r = viewport.getBoundingClientRect();
  return toWorld(r.left + r.width / 2, r.top + r.height / 2);
}

async function insertImage(file: Blob, at: Pt) {
  const url = await io.fileToDataUrl(file);
  const dims = await new Promise<[number, number]>((res) => {
    const im = new Image();
    im.onload = () => res([im.naturalWidth, im.naturalHeight]);
    im.onerror = () => res([400, 300]);
    im.src = url;
  });
  const scale = Math.min(1, 480 / Math.max(dims[0], dims[1]));
  const w = Math.round(dims[0] * scale), h = Math.round(dims[1] * scale);
  const [id] = nextId(S.board);
  let src = url;
  if (url.length > 100_000) {
    // 大きな画像は assets に入れて _blob/ で参照（Claude の形式と同じ）
    const key = "local-" + Math.random().toString(36).slice(2, 10);
    S.board.assets[key] = url;
    src = `_blob/${key}`;
  }
  commit(() => {
    addElements([{ id, type: "image", x: Math.round(at[0] - w / 2), y: Math.round(at[1] - h / 2), w, h, src }]);
    select([id]);
  });
}

viewport.addEventListener("dragover", (e) => e.preventDefault());
viewport.addEventListener("drop", async (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (f.type.startsWith("image/")) return void insertImage(f, toWorld(e.clientX, e.clientY));
  if (f.name.endsWith(".json") || f.type === "application/json") {
    if (!(await confirmReplace())) return;
    openText(await f.text(), null);
  }
});

// ---------------- ツールバー・プロパティ ----------------

const TOOLS: [Tool, string, string][] = [
  ["select", "↖", "選択 (V)"],
  ["hand", "✋", "移動 (H / Space)"],
  ["sticky", "▣", "付箋 (N)"],
  ["rect", "▢", "ブロック (R)"],
  ["ellipse", "◯", "楕円 (O)"],
  ["diamond", "◇", "ひし形 (D)"],
  ["text", "T", "テキスト (T)"],
  ["section", "⬚", "セクション (F)"],
  ["arrow", "→", "矢印 (A)"],
  ["pen", "✎", "ペン (P)"],
  ["eraser", "⌫", "消しゴム（ペン線を消す） (E)"],
  ["laser", "◉", "レーザーポインタ (L)"],
  ["image", "🖼", "画像を挿入"],
];

function drawTools() {
  const nav = $("#tools");
  nav.replaceChildren();
  for (const [t, icon, label] of TOOLS) {
    const b = document.createElement("button");
    b.textContent = icon;
    b.title = label;
    b.className = S.tool === t && !S.play ? "on" : "";
    b.disabled = S.play;
    b.onclick = () => {
      if (t === "image") return pickImage();
      setTool(t);
    };
    nav.appendChild(b);
  }
  const mm = document.createElement("button");
  mm.textContent = "✳";
  mm.title = "マインドマップ（自動レイアウト）";
  mm.disabled = S.play;
  mm.onclick = () => diagramMenu(mm);
  nav.appendChild(mm);
  nav.appendChild(document.createElement("hr"));
  for (const [icon, label, on, fn] of [
    ["⌕", "検索 (Ctrl+F)", !$("#search").hidden, () => openSearch()],
    ["☰", "要素一覧 (Ctrl+Shift+O)", !$("#outline").hidden, () => toggleOutline()],
  ] as [string, string, boolean, () => void][]) {
    const b = document.createElement("button");
    b.textContent = icon;
    b.title = label;
    b.className = on ? "on" : "";
    b.onclick = fn;
    nav.appendChild(b);
  }
  const sep = document.createElement("hr");
  nav.appendChild(sep);
  const play = document.createElement("button");
  play.textContent = S.play ? "■" : "▶";
  play.title = S.play ? "編集に戻る (Esc)" : "再生モード（埋め込みを操作・リンクを開く）";
  play.className = S.play ? "on play" : "play";
  play.onclick = () => togglePlay(!S.play);
  nav.appendChild(play);
  viewport.dataset.tool = S.play ? "play" : S.tool;
}

function togglePlay(on: boolean) {
  S.play = on;
  if (on) {
    S.sel.clear();
    S.tool = "select";
  }
  R.live.clear();
  renderAll();
}

function pickImage() {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/*";
  inp.onchange = () => {
    const f = inp.files?.[0];
    if (f) insertImage(f, centerWorld());
  };
  inp.click();
}

function drawProps() {
  const box = $("#props");
  const els = [...S.sel].map((id) => S.board.els.get(id)).filter((e): e is El => !!e);
  if (S.play || !els.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  const types = new Set(els.map((e) => e.type));
  const has = (...ts: string[]) => ts.some((t) => types.has(t));
  const addLabel = (t: string) => {
    const s = document.createElement("span");
    s.className = "plabel";
    s.textContent = t;
    box.appendChild(s);
  };
  const btn = (label: string, title: string, fn: () => void, on = false) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.title = title;
    if (on) b.className = "on";
    b.onclick = fn;
    box.appendChild(b);
    return b;
  };
  const sep = () => box.appendChild(Object.assign(document.createElement("span"), { className: "psep" }));

  if (has("shape", "container", "note")) {
    addLabel("塗り");
    for (const c of FILL_NAMES) {
      const b = btn("", c, () => {
        S.fillColor = c;
        setProp("color", c, (e) => ["shape", "container", "note"].includes(e.type));
      }, els.some((e) => e.color === c));
      b.className += " swatch";
      b.style.background = FILLS[c];
    }
    sep();
  }
  if (has("text", "arrow", "stroke", "shape")) {
    addLabel(has("shape") && !has("text", "arrow", "stroke") ? "枠線" : "色");
    for (const c of INK_NAMES) {
      const b = btn("", c, () => {
        S.penColor = c;
        if (has("text", "arrow", "stroke")) setProp("color", c, (e) => ["text", "arrow", "stroke"].includes(e.type));
        else setProp("stroke", c, (e) => e.type === "shape");
      });
      b.className += " swatch ink";
      b.style.background = INKS[c];
    }
    if (has("shape") && !has("text", "arrow", "stroke")) btn("なし", "枠線なし", () => setProp("stroke", undefined, (e) => e.type === "shape"));
    sep();
  }
  if (has("shape", "text", "table", "note")) {
    const sel = document.createElement("select");
    sel.title = "文字サイズ";
    for (const s of ["small", "body", "large", "title", "huge"]) sel.add(new Option({ small: "小", body: "本文", large: "大", title: "見出し", huge: "特大" }[s]!, s));
    sel.value = String(els.find((e) => e.size)?.size ?? "body");
    sel.onchange = () => setProp("size", sel.value, (e) => ["shape", "text", "table", "note"].includes(e.type));
    box.appendChild(sel);
    for (const [a, l] of [["left", "⟸"], ["center", "≡"], ["right", "⟹"]]) btn(l, `揃え: ${a}`, () => setProp("textAlign", a, (e) => ["shape", "text", "table", "note"].includes(e.type)), els.some((e) => e.textAlign === a));
    sep();
  }
  if (has("shape")) {
    const sel = document.createElement("select");
    sel.title = "形";
    for (const k of ["rect", "rounded", "pill", "ellipse", "diamond", "hexagon", "parallelogram", "database", "queue", "document", "cloud", "person"]) sel.add(new Option(k, k));
    sel.value = String(els.find((e) => e.type === "shape")?.kind ?? "rounded");
    sel.onchange = () => setProp("kind", sel.value, (e) => e.type === "shape");
    box.appendChild(sel);
    btn("中抜き", "塗りなし（枠線のみ）", () => setProp("hollow", els.some((e) => e.hollow) ? undefined : true, (e) => e.type === "shape"), els.some((e) => e.hollow));
    sep();
  }
  if (has("arrow")) {
    const sel = document.createElement("select");
    sel.title = "矢じり";
    for (const [v, l] of [["end", "→"], ["both", "↔"], ["none", "—"], ["start", "←"]]) sel.add(new Option(l, v));
    const a0 = els.find((e) => e.type === "arrow")!;
    sel.value = Array.isArray(a0.heads) ? (a0.heads[0] !== "none" && a0.heads[1] !== "none" ? "both" : a0.heads[0] !== "none" ? "start" : a0.heads[1] === "none" ? "none" : "end") : a0.head ?? "end";
    sel.onchange = () => {
      const v = sel.value;
      const ids = els.filter((e) => e.type === "arrow").map((e) => e.id);
      commit(() => {
        for (const id of ids) {
          const a = S.board.els.get(id)!;
          delete a.head;
          a.heads = v === "end" ? ["none", "arrow"] : v === "both" ? ["arrow", "arrow"] : v === "none" ? ["none", "none"] : ["arrow", "none"];
        }
      });
    };
    box.appendChild(sel);
    btn("破線", "破線", () => setProp("dash", els.some((e) => e.dash) ? undefined : true, (e) => e.type === "arrow"), els.some((e) => e.dash));
    btn("経路リセット", "折れ方を自動に戻す", () => {
      const ids = els.filter((e) => e.type === "arrow").map((e) => e.id);
      commit(() => { for (const id of ids) { const a = S.board.els.get(id)!; delete a.bends; delete a.fromSide; delete a.toSide; } });
    });
    btn("ラベル", "ラベルを編集", () => editElement(els.find((e) => e.type === "arrow")!.id));
    sep();
  }
  if (types.size === 1 && has("table")) {
    const t = els[0];
    btn("+行", "行を追加", () => commit(() => tableAdd(t, "row")));
    btn("+列", "列を追加", () => commit(() => tableAdd(t, "col")));
    btn("−行", "最後の行を削除", () => commit(() => tableDel(t, "row")));
    btn("−列", "最後の列を削除", () => commit(() => tableDel(t, "col")));
    sep();
  }
  if (els.length === 1 && els[0].type === "html") {
    btn(R.live.has(els[0].id) ? "操作中" : "操作する", "埋め込みを操作（Esc で戻る）", () => { R.live.add(els[0].id); renderAll(); }, R.live.has(els[0].id));
    sep();
  }
  const units = alignUnits().length;
  if (units >= 2) {
    for (const [l, t, k] of [["⇤", "左揃え (Alt+A)", "left"], ["⇹", "左右中央 (Alt+H)", "hcenter"], ["⇥", "右揃え (Alt+D)", "right"], ["⤒", "上揃え (Alt+W)", "top"], ["⇳", "上下中央 (Alt+V)", "vcenter"], ["⤓", "下揃え (Alt+S)", "bottom"]] as [string, string, AlignKind][]) btn(l, t, () => alignSel(k));
    if (units >= 3) {
      btn("|||", "横に等間隔 (Alt+Shift+H)", () => distributeSel("h"));
      btn("☰", "縦に等間隔 (Alt+Shift+V)", () => distributeSel("v"));
    }
    sep();
  }
  const rotatable = els.filter((e) => e.type !== "arrow" && e.type !== "sticker");
  if (rotatable.length === 1) {
    const el = rotatable[0];
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "rot-input";
    inp.step = "1";
    inp.title = "回転（度）";
    inp.value = String(Math.round(rotOf(el)));
    inp.onchange = () => {
      const v = normDeg(Number(inp.value) || 0);
      setProp("rotation", v || undefined, (e) => e.id === el.id);
    };
    addLabel("回転");
    box.appendChild(inp);
    btn("↻", "90° 回転", () => rotateSelBy(90));
    sep();
  } else if (rotatable.length > 1) {
    btn("↻", "まとめて 90° 回転", () => rotateSelBy(90));
    sep();
  }
  // 図のノード（FTA のゲートを選んだときは、その事象）
  const dgEl = els.length === 1 ? (DG.rootIdOf(els[0]) ? els[0] : DG.ownerOf(S.board, els[0])) : null;
  if (dgEl && DG.rootIdOf(dgEl)) diagramProps(dgEl, btn, addLabel, sep);
  btn("⧉", "複製 (Ctrl+D)", () => cmdDuplicate());
  btn("前面", "最前面へ (])", () => cmdOrder(true));
  btn("背面", "最背面へ ([)", () => cmdOrder(false));
  if (els.length > 1) btn("グループ", "グループ化 (Ctrl+G)", () => cmdGroup(true));
  if (els.some((e) => e.groups?.length)) btn("解除", "グループ解除 (Ctrl+Shift+G)", () => cmdGroup(false));
  const locked = els.every((e) => e.locked);
  btn(locked ? "🔒" : "🔓", locked ? "ロック解除" : "ロック", () => setProp("locked", locked ? undefined : true), locked);
  btn("削除", "削除 (Delete)", cmdDelete).className += " danger";
}

function tableAdd(t: El, what: "row" | "col") {
  const cols = Object.entries(t.cols ?? {}) as [string, any][];
  const rows = Object.entries(t.rows ?? {}) as [string, any][];
  const fresh = (prefix: string, keys: string[]) => { let i = keys.length + 1; while (keys.includes(prefix + i)) i++; return prefix + i; };
  if (what === "row") {
    const id = fresh("r", rows.map(([k]) => k));
    t.rows = { ...t.rows, [id]: { at: Math.max(0, ...rows.map(([, r]) => Number(r.at) || 0)) + 1 } };
  } else {
    const id = fresh("c", cols.map(([k]) => k));
    t.cols = { ...t.cols, [id]: { at: Math.max(0, ...cols.map(([, c]) => Number(c.at) || 0)) + 1, w: 120 } };
  }
}
function tableDel(t: El, what: "row" | "col") {
  const map = what === "row" ? t.rows : t.cols;
  const entries = Object.entries(map ?? {}) as [string, any][];
  if (entries.length <= 1) return;
  entries.sort((a, c) => a[1].at - c[1].at);
  const [last] = entries[entries.length - 1];
  delete map[last];
  if (what === "col") for (const r of Object.values(t.rows ?? {}) as any[]) delete r[last];
}

// ---------------- ページ ----------------

function drawPages() {
  const f = $("#pages");
  f.replaceChildren();
  const pages = S.board.pages.filter((p) => !p.gone).sort((a, b) => a.at - b.at);
  for (const p of pages) {
    const b = document.createElement("button");
    b.className = "page" + (p.id === S.page ? " on" : "");
    b.textContent = p.name;
    b.title = "ダブルクリックで名前を変更";
    b.onclick = () => gotoPage(p.id);
    b.ondblclick = () => {
      const inp = document.createElement("input");
      inp.value = p.name;
      inp.className = "page-edit";
      b.replaceWith(inp);
      inp.focus();
      inp.select();
      const done = () => {
        const v = inp.value.trim();
        if (v && v !== p.name) commit(() => { p.name = v; });
        else drawPages();
      };
      inp.onblur = done;
      inp.onkeydown = (e) => { if (e.key === "Enter") inp.blur(); if (e.key === "Escape") { inp.value = p.name; inp.blur(); } };
    };
    f.appendChild(b);
  }
  const add = document.createElement("button");
  add.textContent = "+";
  add.title = "ページを追加";
  add.onclick = () => {
    let i = 1;
    while (S.board.pages.some((p) => p.id === `p${i}`)) i++;
    const at = Math.max(0, ...S.board.pages.map((p) => p.at)) + 1;
    const id = `p${i}`;
    commit(() => S.board.pages.push({ id, name: `ページ ${pages.length + 1}`, at }));
    gotoPage(id);
  };
  f.appendChild(add);
  if (pages.length > 1) {
    const del = document.createElement("button");
    del.textContent = "このページを削除";
    del.className = "danger small";
    del.onclick = async () => {
      if (!(await io.askYesNo("このページと中の要素を削除しますか？"))) return;
      const pid = S.page;
      commit(() => {
        removeIds([...S.board.els.values()].filter((e) => pageOf(e) === pid).map((e) => e.id));
        const p = S.board.pages.find((x) => x.id === pid);
        if (p) p.gone = true;
        S.page = firstPage();
      });
      fit();
    };
    f.appendChild(del);
  }
}

// ---------------- 起動 ----------------

let toastTimer = 0;
function toast(msg: string) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 2600);
}

document.querySelectorAll<HTMLButtonElement>("#topbar [data-cmd]").forEach((b) => {
  b.onclick = () => {
    switch (b.dataset.cmd) {
      case "open": return void cmdOpen();
      case "save": return void cmdSave(false);
      case "saveAs": return void cmdSave(true);
      case "new": return void cmdNew();
      case "undo": return undoRedo(S.undo, S.redo);
      case "redo": return undoRedo(S.redo, S.undo);
      case "fit": return fit();
    }
  };
});
titleInput.addEventListener("change", () => {
  const v = titleInput.value.trim() || "無題のボード";
  if (v !== S.board.title) commit(() => { S.board.title = v; });
  updateTitleBar();
});
titleInput.addEventListener("keydown", (e) => { if (e.key === "Enter") titleInput.blur(); });
$("#empty").addEventListener("dblclick", (e) => e.stopPropagation());
$("#empty").insertAdjacentHTML("beforeend", `<p><button id="open-sample">サンプルを開く</button></p>`);
$("#open-sample").addEventListener("click", async (e) => {
  e.stopPropagation();
  if (await confirmReplace()) openText(sampleText, null);
});
$("#empty").addEventListener("pointerdown", (e) => e.stopPropagation());
document.addEventListener("wb:layout", () => drawOverlay());
window.addEventListener("resize", () => drawOverlay());
viewport.tabIndex = 0;

// ---------------- ツールの切り替え ----------------

function setTool(t: Tool) {
  S.tool = t;
  S.hover = null;
  if (t !== "laser") clearLaser();
  drawTools();
  drawOverlay();
}

function toggleLaserTool() {
  if (S.play) {
    P.laser = !P.laser;
    if (!P.laser) clearLaser();
    drawPresentBar();
    viewport.dataset.tool = P.laser ? "laser" : "play";
    return;
  }
  setTool(S.tool === "laser" ? "select" : "laser");
}

// ---------------- 複製・クイック追加 ----------------

/** ids を複製して新しい id の対応を返す（履歴は呼ぶ側で積む） */
function duplicateIds(ids: string[], offset = 0): Map<string, string> {
  const set = new Set(ids);
  // 両端が複製に含まれる矢印も一緒に
  for (const e of S.board.els.values()) if (e.type === "arrow" && set.has(e.from) && set.has(e.to)) set.add(e.id);
  const src = S.board.order.filter((id) => set.has(id)).map((id) => S.board.els.get(id)!);
  const newIds = nextId(S.board, src.length);
  const map = new Map(src.map((e, i) => [e.id, newIds[i]]));
  const gmap = new Map<string, string>();
  const out: El[] = src.map((e) => {
    const n: El = structuredClone(e);
    n.id = map.get(e.id)!;
    delete n.locked;
    if (typeof n.x === "number") n.x += offset;
    if (typeof n.y === "number") n.y += offset;
    for (const k of ["from", "to"]) {
      if (typeof n[k] === "string") n[k] = map.get(n[k]) ?? n[k];
      else if (Array.isArray(n[k])) n[k] = [n[k][0] + offset, n[k][1] + offset];
    }
    if (n.type === "sticker" && typeof n.on === "string") n.on = map.get(n.on) ?? n.on;
    if (n.dg && typeof n.dg === "object") for (const k of ["d", "p", "c"]) if (typeof n.dg[k] === "string") n.dg[k] = map.get(n.dg[k]) ?? n.dg[k];
    if (n.groups) n.groups = n.groups.map((g) => gmap.get(g) ?? (gmap.set(g, newGroupId()), gmap.get(g)!));
    return n;
  });
  addElements(out);
  return map;
}

/** src と同じ見た目の空のブロックを、中心が c になるように作る（ボードにはまだ入れない） */
function cloneShapeAt(src: El, c: Pt): El {
  const [id] = nextId(S.board);
  const w = src.w ?? 200, h = src.h ?? 100;
  const n: El = { id, type: src.type, x: Math.round(c[0] - w / 2), y: Math.round(c[1] - h / 2), w, h, text: "" };
  for (const k of ["kind", "color", "size", "textAlign", "stroke", "hollow"]) if (src[k] !== undefined) n[k] = src[k];
  if (S.page !== "p1") n.page = S.page;
  return n;
}

const OPP: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/** 選んだブロックの隣に、同じ形のブロックを矢印付きで足す */
function quickAdd(id: string, side: Side) {
  const src = S.board.els.get(id);
  const b = R.rawBox(id);
  if (!src || !b || (src.type !== "shape" && src.type !== "note")) return;
  const gap = 72;
  const dir: Pt = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[side] as Pt;
  const step = dir[0] ? b.w + gap : b.h + gap;
  let c: Pt = [b.x + b.w / 2 + dir[0] * step, b.y + b.h / 2 + dir[1] * step];
  // 空いている所まで進める
  const others = R.visible().filter((e) => e.type !== "arrow" && e.type !== "container" && e.type !== "stroke").map((e) => R.boxOf(e.id)).filter((x): x is Box => !!x);
  for (let i = 0; i < 12; i++) {
    const nb: Box = { x: c[0] - b.w / 2 - 12, y: c[1] - b.h / 2 - 12, w: b.w + 24, h: b.h + 24 };
    if (!others.some((o) => intersects(o, nb))) break;
    c = [c[0] + dir[0] * (dir[0] ? b.w + 24 : 0) + (dir[0] ? 0 : b.w + 24), c[1] + dir[1] * (dir[1] ? b.h + 24 : 0)];
  }
  const n = cloneShapeAt(src, c);
  const [aid] = nextId(S.board, 2).slice(1);
  commit(() => {
    addElements([n, { id: aid, type: "arrow", from: id, to: n.id, fromSide: side, toSide: OPP[side] } as El]);
    select([n.id]);
  });
  const nb = R.boxOf(n.id);
  const vr = viewport.getBoundingClientRect();
  if (nb) {
    const s = toScreen(nb);
    if (s.x < 0 || s.y < 0 || s.x + s.w > vr.width || s.y + s.h > vr.height) centerOn(nb);
  }
  editElement(n.id);
}

// ---------------- 自動レイアウト図（マインドマップ） ----------------

function revealBox(id: string) {
  const nb = R.boxOf(id);
  if (!nb) return;
  const vr = viewport.getBoundingClientRect();
  const s = toScreen(nb);
  if (s.x < 0 || s.y < 0 || s.x + s.w > vr.width || s.y + s.h > vr.height) centerOn(nb);
}

/** 子・兄弟を足して、そのまま文字を書けるようにする */
function diagramAdd(id: string, how: "child" | "sibling") {
  const n = how === "child" ? DG.makeChild(S.board, id) : DG.makeSibling(S.board, id);
  if (!n) return;
  commit(() => {
    S.board.els.set(n.id, n);
    insertOrder(n);
    DG.settle(S.board, n);
    select([n.id]);
  });
  revealBox(n.id);
  editElement(n.id);
}

/** アウトラインの各項目を、id のノードの子孫として足す */
function diagramAddOutline(id: string, text: string): boolean {
  const SYN = "\u0000";
  const tree = DG.parseOutline(text, SYN);
  if (!tree) return false;
  const tops = tree.text === SYN ? tree.children : [tree];
  commit(() => {
    const add = (parentId: string, t: { text: string; children: any[] }) => {
      const n = DG.makeChild(S.board, parentId, t.text);
      if (!n) return;
      S.board.els.set(n.id, n);
      insertOrder(n);
      for (const c of t.children) add(n.id, c);
    };
    for (const t of tops) add(id, t);
  });
  return true;
}

function diagramCreate(outline: string, kind = "mindmap") {
  const tree = DG.parseOutline(outline, kind === "fta" ? "頂上事象" : undefined);
  if (!tree) return;
  const els = DG.createFromOutline(S.board, kind, tree, centerWorld());
  commit(() => {
    addElements(els);
    select([els[0].id]);
  });
  const ids = els.map((e) => e.id);
  const u = boxUnion(ids.map((id) => R.boxOf(id)).filter((b): b is Box => !!b));
  if (u) {
    const vr = viewport.getBoundingClientRect();
    const s = toScreen(u);
    if (s.x < 0 || s.y < 0 || s.x + s.w > vr.width || s.y + s.h > vr.height) animateView(viewFor(u));
  }
}

const DG_SAMPLE = "中心テーマ\n- アイデア\n  - 詳しく\n- 課題\n- 次にやること";
const FTA_SAMPLE = [
  "システムが停止する [OR]",
  "- 電源を失う [AND]",
  "  - 商用電源の停電 [p=0.01]",
  "  - 非常用発電機が起動しない [OR]",
  "    - 燃料切れ [p=0.005]",
  "    - 起動装置の故障 [p=0.002]",
  "- 制御装置の故障 [p=0.001]",
  "- 冷却が止まる [2/3]",
  "  - ポンプ A の故障 [p=0.02]",
  "  - ポンプ B の故障 [p=0.02]",
  "  - ポンプ C の故障 [p=0.02]",
  "- 誤操作 [未展開] [p=0.0005]",
].join("\n");

function diagramMenu(anchor: HTMLElement) {
  openMenu(anchor, [
    { label: "新しいマインドマップ", run: () => diagramCreate(DG_SAMPLE) },
    { label: "マインドマップをアウトラインから作成…", run: () => outlineDialog("mindmap") },
    { label: "新しい故障の木（FTA）", run: () => diagramCreate(FTA_SAMPLE, "fta") },
    { label: "故障の木をアウトラインから作成…", run: () => outlineDialog("fta") },
  ]);
}

function outlineDialog(kind = "mindmap") {
  const isFta = kind === "fta";
  const wrap = document.createElement("div");
  wrap.className = "dg-dialog";
  wrap.innerHTML =
    `<div class="dg-box" role="dialog" aria-label="アウトラインから作成"><h3>${isFta ? "故障の木をアウトラインから作成" : "アウトラインから作成"}</h3>` +
    (isFta
      ? `<p>字下げした箇条書きを貼り付けてください。1 行目が頂上事象です。[AND] [OR] [2/3] [XOR] [禁止] [PAND] でゲート、[p=0.001] で基本事象の確率、[未展開] で未展開事象になります（ゲートの既定は OR）。</p>`
      : `<p>字下げした箇条書き（Markdown）を貼り付けてください。1 行目が中心になります。</p>`) +
    `<textarea rows="12" spellcheck="false"></textarea>` +
    `<div class="dg-actions"><button type="button" data-a="cancel">キャンセル</button><button type="button" data-a="ok" class="primary">作成</button></div></div>`;
  document.body.appendChild(wrap);
  const ta = wrap.querySelector("textarea")!;
  ta.value = isFta ? FTA_SAMPLE : DG_SAMPLE;
  const close = () => { wrap.remove(); viewport.focus(); };
  const ok = () => { const v = ta.value; close(); diagramCreate(v, kind); };
  wrap.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).dataset.a;
    if (a === "ok") ok();
    else if (a === "cancel" || e.target === wrap) close();
  });
  ta.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ok(); }
    if (e.key === "Tab") {
      // Tab / Shift+Tab で行の字下げ
      e.preventDefault();
      const a = ta.selectionStart, v = ta.value;
      const ls = v.lastIndexOf("\n", a - 1) + 1;
      if (e.shiftKey) {
        if (v.startsWith("  ", ls)) { ta.setRangeText("", ls, ls + 2, "end"); ta.setSelectionRange(Math.max(ls, a - 2), Math.max(ls, a - 2)); }
      } else { ta.setRangeText("  ", ls, ls, "end"); ta.setSelectionRange(a + 2, a + 2); }
    }
  });
  ta.focus();
  ta.select();
}

let dropHint: string | null = null;

function clearDropHint() {
  if (dropHint) R.nodes.get(dropHint)?.dom?.classList.remove("dg-drop");
  dropHint = null;
}

/** 図のノードをドラッグ中: オーガニックなら周りを物理でよけさせ、付け替え先を光らせる */
function diagramDragHint(d: Extract<Drag, { kind: "move" }>) {
  clearDropHint();
  if (d.dup || S.sel.size !== 1) return;
  const id = [...S.sel][0];
  const el = S.board.els.get(id);
  const rid = DG.rootIdOf(el);
  if (!el || !rid || rid === id) return;
  DG.liveRelax(S.board, rid, new Set(d.orig.keys()));
  const c: Pt = [(el.x ?? 0) + (el.w ?? 0) / 2, (el.y ?? 0) + (el.h ?? 0) / 2];
  const t = DG.dropTarget(S.board, id, c, (x) => R.boxOf(x));
  if (!t) return;
  dropHint = t;
  requestAnimationFrame(() => { if (dropHint === t) R.nodes.get(t)?.dom?.classList.add("dg-drop"); });
}

/** ドラッグを終えたとき: 付け替え・並べ替え・固定。最後の renderAll で配置し直す */
function diagramDrop(d: Extract<Drag, { kind: "move" }>) {
  clearDropHint();
  if (!d.pushed || S.sel.size !== 1) return;
  const id = [...S.sel][0];
  const el = S.board.els.get(id);
  const rid = DG.rootIdOf(el);
  if (!el || !rid || rid === id) return;
  const c: Pt = [(el.x ?? 0) + (el.w ?? 0) / 2, (el.y ?? 0) + (el.h ?? 0) / 2];
  DG.dropNode(S.board, id, c, (x) => R.boxOf(x));
}

function diagramProps(el: El, btn: (label: string, title: string, fn: () => void, on?: boolean) => HTMLButtonElement, addLabel: (t: string) => void, sep: () => void) {
  const rid = DG.rootIdOf(el)!;
  const root = S.board.els.get(rid);
  if (!root) return;
  const o = DG.optsOf(root);
  const setOpt = (k: string, v: unknown) => commit(() => { root.diagram = { ...root.diagram, [k]: v }; });
  if (o.kind === "fta") return ftaProps(el, root, btn, addLabel, sep);
  addLabel("マインドマップ");
  btn("＋子", "子を追加 (Tab)", () => diagramAdd(el.id, "child"));
  if (el.id !== rid) btn("＋兄弟", "兄弟を追加 (Enter)", () => diagramAdd(el.id, "sibling"));
  sep();
  addLabel("配置");
  btn("ツリー", "ツリー配置（毎回同じ形）", () => setOpt("mode", "tree"), o.mode !== "organic");
  btn("放射", "放射状（物理で配置。ドラッグした位置で固定）", () => setOpt("mode", "organic"), o.mode === "organic");
  if (o.mode === "organic") {
    btn("固定を外す", "ドラッグで固定した位置を戻す", () => commit(() => DG.unpinAll(S.board, rid)));
  } else {
    btn("→", "右へ広げる", () => setOpt("dir", "right"), o.dir === "right");
    btn("↔", "両側へ広げる", () => setOpt("dir", "both"), (o.dir ?? "both") === "both");
    btn("←", "左へ広げる", () => setOpt("dir", "left"), o.dir === "left");
    btn("曲線", "枝を曲線（ペン線）で描く", () => setOpt("edge", "curve"), o.edge !== "elbow");
    btn("直角", "枝を直角の線（矢じりなし）で描く", () => setOpt("edge", "elbow"), o.edge === "elbow");
  }
  btn(o.auto === false ? "自動 OFF" : "自動", "自動レイアウトのオン・オフ", () => setOpt("auto", o.auto === false), o.auto !== false);
  btn("MD", "アウトライン（Markdown）をコピー", () => {
    void navigator.clipboard?.writeText(DG.outlineOf(S.board, rid)).then(() => toast("アウトラインをコピーしました"), () => toast("コピーできませんでした"));
  });
  btn("解除", "普通の図形に戻す（自動レイアウトをやめる）", () => commit(() => DG.unwrap(S.board, rid)));
  sep();
}

// ---------- 故障の木（FTA） ----------

function findNode(root: DG_DNode | null, id: string): DG_DNode | null {
  if (!root) return null;
  if (root.id === id) return root;
  for (const c of root.children) {
    const r = findNode(c, id);
    if (r) return r;
  }
  return null;
}

function ftaProps(el: El, root: El, btn: (label: string, title: string, fn: () => void, on?: boolean) => HTMLButtonElement, addLabel: (t: string) => void, sep: () => void) {
  const box = $("#props");
  const rid = root.id;
  const tree = DG.treeOf(S.board, rid);
  const node = findNode(tree, el.id);
  const f = FTA.ftaOf(el);
  const setFta = (k: string, v: unknown) => commit(() => {
    const next = { ...FTA.ftaOf(el), [k]: v };
    if (v === undefined) delete next[k];
    el.fta = next;
  });
  addLabel("故障の木");
  btn("＋子", "下に事象を追加 (Tab)", () => diagramAdd(el.id, "child"));
  if (el.id !== rid) btn("＋兄弟", "隣に事象を追加 (Enter)", () => diagramAdd(el.id, "sibling"));
  sep();
  if (node?.children.length) {
    addLabel("ゲート");
    const g = FTA.gateOf(el);
    for (const x of FTA.GATES) btn(x.label, x.title, () => setFta("gate", x.id), g === x.id);
    if (g === "kofn") {
      const inp = document.createElement("input");
      inp.type = "number";
      inp.className = "rot-input";
      inp.min = "1";
      inp.max = String(node.children.length);
      inp.title = "k（何個以上で起きるか）";
      inp.value = String(FTA.kOf(el, node.children.length));
      inp.onchange = () => setFta("k", Math.max(1, Math.min(node.children.length, Math.round(Number(inp.value) || 1))));
      box.appendChild(inp);
      addLabel(`/ ${node.children.length}`);
    }
  } else if (el.id !== rid) {
    addLabel("事象");
    btn("基本", "基本事象（角丸四角）", () => setFta("t", undefined), f.t !== "undev");
    btn("未展開", "未展開事象（ひし形）", () => setFta("t", "undev"), f.t === "undev");
    addLabel("p");
    const inp = document.createElement("input");
    inp.className = "p-input";
    inp.placeholder = "確率";
    inp.title = "発生確率（0〜1。例: 0.001 や 1e-4）";
    inp.value = f.p !== undefined ? String(f.p) : "";
    inp.onchange = () => {
      const v = inp.value.trim();
      const n = Number(v);
      if (!v) return setFta("p", undefined);
      if (!Number.isFinite(n) || n < 0 || n > 1) return toast("確率は 0〜1 の数で入れてください");
      setFta("p", n);
    };
    inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") inp.blur(); });
    box.appendChild(inp);
  }
  if (node) {
    const q = FTA.probability(node);
    if (q !== null && node.children.length) addLabel(`Q = ${FTA.fmtP(q)}`);
  }
  sep();
  btn("カットセット", "頂上事象の最小カットセットを出す", () => showCutSets(rid));
  btn("MD", "アウトライン（Markdown）をコピー", () => {
    void navigator.clipboard?.writeText(DG.outlineOf(S.board, rid)).then(() => toast("アウトラインをコピーしました"), () => toast("コピーできませんでした"));
  });
  const o = DG.optsOf(root);
  btn("↓", "上から下へ（頂上事象が上）", () => commit(() => { root.diagram = { ...root.diagram, dir: "down" }; }), o.dir !== "right");
  btn("→", "左から右へ（頂上事象が左）", () => commit(() => { root.diagram = { ...root.diagram, dir: "right" }; }), o.dir === "right");
  btn(o.auto === false ? "自動 OFF" : "自動", "自動レイアウトのオン・オフ", () => commit(() => { root.diagram = { ...root.diagram, auto: o.auto === false }; }), o.auto !== false);
  btn("解除", "普通の図形に戻す（自動レイアウトをやめる）", () => commit(() => DG.unwrap(S.board, rid)));
  sep();
}

/** 最小カットセットのダイアログ */
function showCutSets(rid: string) {
  const tree = DG.treeOf(S.board, rid);
  if (!tree) return;
  const { sets, truncated } = FTA.cutSets(tree);
  // 基本事象の確率（同じ文字は同じ事象）
  const pOf = new Map<string, number>();
  const walk = (n: DG_DNode) => {
    if (!n.children.length) {
      const p = FTA.ftaOf(n.el).p;
      const k = String(n.el.text ?? n.id).replace(/\s+/g, " ").trim() || n.id;
      if (typeof p === "number") pOf.set(k, p);
    }
    n.children.forEach(walk);
  };
  walk(tree);
  const rows = sets.map((s) => {
    const p = s.every((x) => pOf.has(x)) ? s.reduce((a, x) => a * pOf.get(x)!, 1) : null;
    return { s, p };
  }).sort((a, b) => a.s.length - b.s.length || (b.p ?? -1) - (a.p ?? -1));
  const q = FTA.probability(tree);
  const text = [
    `頂上事象: ${String(tree.el.text ?? "")}`,
    q !== null ? `頂上事象の確率 Q = ${FTA.fmtP(q)}（事象は独立と仮定）` : "",
    `最小カットセット ${rows.length} 件${truncated ? "（多すぎるため途中まで）" : ""}`,
    ...rows.map((r, i) => `${i + 1}. {${r.s.join(", ")}}${r.p !== null ? `  p = ${FTA.fmtP(r.p)}` : ""}`),
  ].filter(Boolean).join("\n");
  const wrap = document.createElement("div");
  wrap.className = "dg-dialog";
  const boxEl = document.createElement("div");
  boxEl.className = "dg-box";
  boxEl.setAttribute("role", "dialog");
  const h = document.createElement("h3");
  h.textContent = `最小カットセット（${rows.length} 件）`;
  const note = document.createElement("p");
  note.textContent = "頂上事象を起こす、基本事象の最小の組です。1 つだけの組は単一故障点です。同じ文字の基本事象は同じ事象として扱い、XOR は OR として数えます。";
  const pre = document.createElement("pre");
  pre.className = "cut-sets";
  pre.textContent = text;
  const act = document.createElement("div");
  act.className = "dg-actions";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "コピー";
  copy.onclick = () => void navigator.clipboard?.writeText(text).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "primary";
  close.textContent = "閉じる";
  const done = () => { wrap.remove(); viewport.focus(); };
  close.onclick = done;
  wrap.addEventListener("click", (e) => { if (e.target === wrap) done(); });
  wrap.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") done(); });
  act.append(copy, close);
  boxEl.append(h, note, pre, act);
  wrap.appendChild(boxEl);
  document.body.appendChild(wrap);
  close.focus();
}

// ---------------- 消しゴム ----------------

function eraseAt(cx: number, cy: number) {
  const d = drag;
  if (!d || d.kind !== "erase") return;
  const hits = new Set<string>();
  for (const [ox, oy] of [[0, 0], [-6, 0], [6, 0], [0, -6], [0, 6]]) {
    for (const node of document.elementsFromPoint(cx + ox, cy + oy)) {
      const el = (node as HTMLElement).closest?.(".el-stroke") as HTMLElement | null;
      if (el && world.contains(el)) hits.add(el.dataset.id!);
    }
  }
  const ids = [...hits].filter((id) => !S.board.els.get(id)?.locked);
  if (!ids.length) return;
  if (!d.pushed) {
    pushHistory();
    d.pushed = true;
  }
  removeIds(ids);
  markDirty();
  R.render();
}

// ---------------- レーザーポインタ ----------------

const laserPts: { x: number; y: number; t: number }[] = [];
let laserAnim = 0;

function laserAdd(cx: number, cy: number) {
  const r = viewport.getBoundingClientRect();
  laserPts.push({ x: cx - r.left, y: cy - r.top, t: performance.now() });
  if (!laserAnim) laserAnim = requestAnimationFrame(drawLaser);
}

function clearLaser() {
  laserPts.length = 0;
  const cv = $<HTMLCanvasElement>("#laser");
  cv.getContext("2d")!.clearRect(0, 0, cv.width, cv.height);
}

function drawLaser() {
  laserAnim = 0;
  const cv = $<HTMLCanvasElement>("#laser");
  const dpr = devicePixelRatio || 1;
  const r = viewport.getBoundingClientRect();
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
    cv.width = Math.round(r.width * dpr);
    cv.height = Math.round(r.height * dpr);
  }
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  const now = performance.now();
  const LIFE = 700;
  while (laserPts.length && now - laserPts[0].t > LIFE) laserPts.shift();
  g.lineCap = "round";
  g.lineJoin = "round";
  for (let i = 1; i < laserPts.length; i++) {
    const a = laserPts[i - 1], b = laserPts[i];
    const k = 1 - (now - b.t) / LIFE;
    g.strokeStyle = `rgba(232, 60, 48, ${0.85 * k})`;
    g.lineWidth = 2 + 5 * k;
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  }
  const last = laserPts[laserPts.length - 1];
  if (last) {
    g.fillStyle = "rgba(232, 60, 48, 0.9)";
    g.beginPath();
    g.arc(last.x, last.y, 5, 0, Math.PI * 2);
    g.fill();
  }
  if (laserPts.length) laserAnim = requestAnimationFrame(drawLaser);
}

// ---------------- 書式のコピー ----------------

const STYLE_KEYS = ["color", "stroke", "size", "textAlign", "kind", "hollow", "dash", "heads", "head", "width"];

function copyStyle() {
  const el = [...S.sel].map((id) => S.board.els.get(id)).find(Boolean);
  if (!el) return;
  const st: Record<string, any> = { __type: el.type };
  for (const k of STYLE_KEYS) if (el[k] !== undefined) st[k] = structuredClone(el[k]);
  S.styleClip = st;
  toast("書式をコピーしました（Ctrl+Alt+V で貼り付け）");
}

function pasteStyle() {
  const st = S.styleClip;
  if (!st || !S.sel.size) return;
  const allowed: Record<string, string[]> = {
    shape: ["color", "stroke", "size", "textAlign", "kind", "hollow"],
    note: ["color", "size", "textAlign"],
    container: ["color"],
    text: ["color", "size", "textAlign"],
    arrow: ["color", "dash", "heads", "head", "width"],
    stroke: ["color", "width"],
    table: ["size", "textAlign"],
  };
  commit(() => {
    for (const id of S.sel) {
      const el = S.board.els.get(id);
      if (!el || el.locked) continue;
      const keys = allowed[el.type] ?? [];
      for (const k of keys) {
        if (k === "color" && st.__type !== el.type && (["shape", "note", "container"].includes(el.type) !== ["shape", "note", "container"].includes(st.__type))) continue;
        if (k === "kind" && st.__type !== "shape") continue;
        if (st[k] !== undefined) el[k] = structuredClone(st[k]);
        else if (st.__type === el.type) delete el[k];
      }
    }
  });
}

// ---------------- 整列・等間隔 ----------------

/** 整列の単位: 選択中の要素（グループは 1 つ）。矢印は除く */
function alignUnits(): { ids: string[]; box: Box }[] {
  const seen = new Set<string>();
  const units: { ids: string[]; box: Box }[] = [];
  for (const id of S.sel) {
    if (seen.has(id)) continue;
    const el = S.board.els.get(id);
    if (!el || el.type === "arrow" || el.locked) continue;
    const mates = groupMates(id).filter((m) => S.sel.has(m));
    const ids = new Set<string>();
    for (const m of mates) {
      seen.add(m);
      ids.add(m);
      const me = S.board.els.get(m);
      if (me?.type === "container") {
        const cb = R.boxOf(m);
        for (const o of R.visible()) {
          const ob = R.boxOf(o.id);
          if (cb && ob && o.type !== "arrow" && o.id !== m && contains(cb, ob)) ids.add(o.id);
        }
      }
    }
    for (const e of S.board.els.values()) if (e.type === "sticker" && ids.has(e.on)) ids.add(e.id);
    const box = boxUnion(mates.map((m) => R.boxOf(m)).filter((b): b is Box => !!b));
    if (box) units.push({ ids: [...ids], box });
  }
  return units;
}

function shiftIds(ids: string[], dx: number, dy: number) {
  for (const id of ids) {
    const el = S.board.els.get(id);
    if (!el || typeof el.x !== "number") continue; // 場所のない投票ステッカーは動かさない
    el.x = Math.round(el.x + dx);
    el.y = Math.round((el.y ?? 0) + dy);
  }
}

type AlignKind = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";

function alignSel(kind: AlignKind) {
  const us = alignUnits();
  if (us.length < 2) return;
  const u = boxUnion(us.map((x) => x.box))!;
  commit(() => {
    for (const { ids, box } of us) {
      const dx = kind === "left" ? u.x - box.x : kind === "right" ? u.x + u.w - (box.x + box.w) : kind === "hcenter" ? u.x + u.w / 2 - (box.x + box.w / 2) : 0;
      const dy = kind === "top" ? u.y - box.y : kind === "bottom" ? u.y + u.h - (box.y + box.h) : kind === "vcenter" ? u.y + u.h / 2 - (box.y + box.h / 2) : 0;
      shiftIds(ids, dx, dy);
    }
  });
}

function distributeSel(axis: "h" | "v") {
  const us = alignUnits();
  if (us.length < 3) return toast("等間隔に並べるには 3 つ以上選んでください");
  const key = axis === "h" ? "x" : "y", len = axis === "h" ? "w" : "h";
  us.sort((a, b) => a.box[key] - b.box[key]);
  const first = us[0].box, last = us[us.length - 1].box;
  const total = us.reduce((s, x) => s + x.box[len], 0);
  const gap = (last[key] + last[len] - first[key] - total) / (us.length - 1);
  commit(() => {
    let pos = first[key] + first[len] + gap;
    for (const x of us.slice(1, -1)) {
      const d = pos - x.box[key];
      shiftIds(x.ids, axis === "h" ? d : 0, axis === "v" ? d : 0);
      pos += x.box[len] + gap;
    }
  });
}

// ---------------- メニュー（ズーム・書き出し・右クリック共通） ----------------

type MenuItem = { label: string; key?: string; run: () => void; disabled?: boolean } | "sep";
let menuEl: HTMLDivElement | null = null;

function openMenu(at: HTMLElement | Pt, items: MenuItem[], dir: "down" | "up" = "down") {
  closeMenu();
  const m = document.createElement("div");
  m.className = "menu";
  for (const it of items) {
    if (it === "sep") {
      m.appendChild(Object.assign(document.createElement("hr"), {}));
      continue;
    }
    const b = document.createElement("button");
    b.disabled = !!it.disabled;
    b.innerHTML = `<span>${escHtml(it.label)}</span>${it.key ? `<kbd>${escHtml(it.key)}</kbd>` : ""}`;
    b.onclick = (e) => {
      e.stopPropagation();
      closeMenu();
      it.run();
    };
    m.appendChild(b);
  }
  document.body.appendChild(m);
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x: number, y: number;
  if (Array.isArray(at)) [x, y] = at;
  else {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = dir === "up" ? r.top - mh - 6 : r.bottom + 4;
  }
  x = Math.max(4, Math.min(x, innerWidth - mw - 4));
  y = Math.max(4, Math.min(y, innerHeight - mh - 4));
  m.style.left = `${x}px`;
  m.style.top = `${y}px`;
  menuEl = m;
}

function closeMenu() {
  menuEl?.remove();
  menuEl = null;
}

document.addEventListener("pointerdown", (e) => {
  if (menuEl && !(e.target as HTMLElement).closest(".menu")) closeMenu();
}, true);

function escHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

viewport.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (S.play || (e.target as HTMLElement).closest?.("#hud")) return;
  const target = document.elementFromPoint(e.clientX, e.clientY);
  const el = hitElement(target);
  const at: Pt = [e.clientX, e.clientY];
  if (el && !S.sel.has(el.id)) select(groupMates(el.id));
  if (!el) {
    const [wx, wy] = toWorld(e.clientX, e.clientY);
    return openMenu(at, [
      { label: "貼り付け", key: "Ctrl+V", run: () => pasteAt([wx, wy]), disabled: !S.clipboard },
      { label: "すべて選択", key: "Ctrl+A", run: () => select(R.visible().map((x) => x.id)) },
      "sep",
      { label: "付箋を追加", run: () => { const id = createAt("sticky", wx, wy); if (id) { select([id]); renderAll(); editElement(id); } } },
      { label: "テキストを追加", run: () => { const id = createAt("text", wx, wy); if (id) { select([id]); renderAll(); editElement(id); } } },
      "sep",
      { label: "全体を表示", key: "Shift+1", run: () => fit(true) },
      { label: (settings.grid ? "✓ " : "　") + "グリッドを表示", run: () => { settings.grid = !settings.grid; saveSettings(); } },
    ]);
  }
  const multi = alignUnits().length >= 2;
  const els = [...S.sel].map((id) => S.board.els.get(id)!).filter(Boolean);
  const locked = els.every((x) => x.locked);
  const items: MenuItem[] = [
    { label: "切り取り", key: "Ctrl+X", run: () => { copySel(); cmdDelete(); } },
    { label: "コピー", key: "Ctrl+C", run: copySel },
    { label: "貼り付け", key: "Ctrl+V", run: () => pasteAt(toWorld(e.clientX, e.clientY)), disabled: !S.clipboard },
    { label: "複製", key: "Ctrl+D", run: () => cmdDuplicate() },
    "sep",
    { label: "書式をコピー", key: "Ctrl+Alt+C", run: copyStyle },
    { label: "書式を貼り付け", key: "Ctrl+Alt+V", run: pasteStyle, disabled: !S.styleClip },
    "sep",
    { label: "最前面へ", key: "]", run: () => cmdOrder(true) },
    { label: "最背面へ", key: "[", run: () => cmdOrder(false) },
  ];
  if (multi) {
    items.push("sep",
      { label: "左揃え", key: "Alt+A", run: () => alignSel("left") },
      { label: "左右中央揃え", key: "Alt+H", run: () => alignSel("hcenter") },
      { label: "右揃え", key: "Alt+D", run: () => alignSel("right") },
      { label: "上揃え", key: "Alt+W", run: () => alignSel("top") },
      { label: "上下中央揃え", key: "Alt+V", run: () => alignSel("vcenter") },
      { label: "下揃え", key: "Alt+S", run: () => alignSel("bottom") },
      { label: "横に等間隔", key: "Alt+Shift+H", run: () => distributeSel("h"), disabled: alignUnits().length < 3 },
      { label: "縦に等間隔", key: "Alt+Shift+V", run: () => distributeSel("v"), disabled: alignUnits().length < 3 });
  }
  items.push("sep");
  if (S.sel.size > 1) items.push({ label: "グループ化", key: "Ctrl+G", run: () => cmdGroup(true) });
  if (els.some((x) => x.groups?.length)) items.push({ label: "グループ解除", key: "Ctrl+Shift+G", run: () => cmdGroup(false) });
  if (els.some((x) => x.rotation)) items.push({ label: "回転を戻す", run: () => setProp("rotation", undefined) });
  items.push(
    { label: "90° 回転", run: () => rotateSelBy(90) },
    { label: locked ? "ロック解除" : "ロック", run: () => setProp("locked", locked ? undefined : true) },
    "sep",
    { label: "削除", key: "Delete", run: cmdDelete },
  );
  openMenu(at, items);
});

function rotateSelBy(deg: number) {
  const ids = [...movingSet()];
  const orig = new Map(ids.map((id) => [id, origOf(id)] as const));
  if (ids.length === 1) {
    const b = R.rawBox(ids[0]);
    if (!b) return;
    commit(() => applyRotation(orig, [b.x + b.w / 2, b.y + b.h / 2], deg));
    return;
  }
  const u = boxUnion(ids.map((id) => R.boxOf(id)).filter((b): b is Box => !!b));
  if (!u) return;
  commit(() => applyRotation(orig, [u.x + u.w / 2, u.y + u.h / 2], deg));
}

function pasteAt(p: Pt) {
  if (!S.clipboard) return;
  const els = structuredClone(S.clipboard);
  const u = boxUnion(els.filter((x) => typeof x.x === "number").map((x) => ({ x: x.x!, y: x.y!, w: x.w ?? 0, h: x.h ?? 0 })));
  const off = u ? [Math.round(p[0] - u.x), Math.round(p[1] - u.y)] : [24, 24];
  for (const x of els) {
    if (typeof x.x === "number") { x.x += off[0] - 24; x.y = (x.y ?? 0) + off[1] - 24; }
    for (const k of ["from", "to"]) if (Array.isArray(x[k])) x[k] = [x[k][0] + off[0] - 24, x[k][1] + off[1] - 24];
  }
  pasteEls(els);
}

// ---------------- 検索 ----------------

let searchHits: { id: string; page: string }[] = [];
let searchIdx = -1;

function textOf(el: El): string {
  const parts = [el.text, el.label, el.title, el.placeholder];
  if (el.type === "table") for (const r of Object.values(el.rows ?? {}) as any[]) for (const [k, v] of Object.entries(r)) if (k !== "at") parts.push(String(v));
  if (el.type === "html") parts.push(htmlTitle(String(el.html ?? "")));
  if (typeof el.sketch === "string") parts.push(el.sketch.replace(/<[^>]+>/g, " "));
  return parts.filter((x) => typeof x === "string" && x).join(" ");
}

function openSearch() {
  const box = $("#search");
  box.hidden = false;
  const inp = $<HTMLInputElement>("#search-q");
  inp.focus();
  inp.select();
  runSearch();
}

function closeSearch() {
  $("#search").hidden = true;
  viewport.focus();
}

function runSearch() {
  const q = $<HTMLInputElement>("#search-q").value.trim().toLowerCase();
  searchHits = [];
  searchIdx = -1;
  if (q) {
    const pageOrder = new Map(S.board.pages.map((p) => [p.id, p.at]));
    const hits = S.board.order
      .map((id) => S.board.els.get(id)!)
      .filter((el) => el && textOf(el).toLowerCase().includes(q))
      .map((el) => ({ id: el.id, page: pageOf(el) }));
    hits.sort((a, b) => (pageOrder.get(a.page) ?? 0) - (pageOrder.get(b.page) ?? 0));
    searchHits = hits;
  }
  $("#search-count").textContent = q ? (searchHits.length ? `${searchHits.length} 件` : "見つかりません") : "";
}

function searchGo(dir: 1 | -1) {
  if (!searchHits.length) return;
  searchIdx = (searchIdx + dir + searchHits.length) % searchHits.length;
  const h = searchHits[searchIdx];
  if (h.page !== S.page) gotoPage(h.page);
  select([h.id]);
  const b = R.boxOf(h.id);
  if (b) animateView(viewFor(b, 160, Math.max(S.view.z, 1)));
  $("#search-count").textContent = `${searchIdx + 1} / ${searchHits.length}`;
}

$<HTMLInputElement>("#search-q").addEventListener("input", runSearch);
$<HTMLInputElement>("#search-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); searchGo(e.shiftKey ? -1 : 1); }
});
$("#search-prev").onclick = () => searchGo(-1);
$("#search-next").onclick = () => searchGo(1);
$("#search-close").onclick = closeSearch;

// ---------------- 要素一覧 ----------------

const TYPE_ICON: Record<string, string> = { shape: "▢", note: "▣", container: "⬚", text: "T", arrow: "→", stroke: "✎", image: "🖼", html: "⧉", table: "▦", link: "↗", sticker: "★" };

function toggleOutline(on?: boolean) {
  const p = $("#outline");
  p.hidden = on === undefined ? !p.hidden : !on;
  if (!p.hidden) drawOutline();
  drawTools();
}

function labelOf(el: El): string {
  const t = textOf(el).replace(/[*`#]/g, "").replace(/\s+/g, " ").trim();
  if (t) return t.slice(0, 40);
  return { arrow: "矢印", stroke: "ペン線", image: "画像", sticker: "ステッカー" }[el.type] ?? el.type;
}

function drawOutline() {
  const p = $("#outline");
  p.replaceChildren();
  const head = document.createElement("div");
  head.className = "ol-head";
  head.textContent = `要素一覧 — ${S.board.pages.find((x) => x.id === S.page)?.name ?? ""}`;
  const close = document.createElement("button");
  close.textContent = "×";
  close.onclick = () => toggleOutline(false);
  head.appendChild(close);
  p.appendChild(head);
  const list = R.visible().filter((e) => e.type !== "arrow" && R.boxOf(e.id));
  const sections = list.filter((e) => e.type === "container");
  const owner = new Map<string, string>();
  for (const el of list) {
    if (el.type === "container") continue;
    const b = R.boxOf(el.id);
    if (!b) continue;
    const sec = sections.filter((s) => { const sb = R.boxOf(s.id); return sb && contains(sb, b); }).sort((a, c) => (R.boxOf(a.id)!.w * R.boxOf(a.id)!.h) - (R.boxOf(c.id)!.w * R.boxOf(c.id)!.h))[0];
    if (sec) owner.set(el.id, sec.id);
  }
  // 上から下・左から右の順
  const pos = (id: string) => { const b = R.boxOf(id); return b ? b.y * 10000 + b.x : 0; };
  const byPos = (a: El, b: El) => pos(a.id) - pos(b.id);
  const item = (el: El, depth: number) => {
    const b = document.createElement("button");
    b.className = "ol-item" + (S.sel.has(el.id) ? " on" : "");
    b.style.paddingLeft = `${10 + depth * 16}px`;
    b.innerHTML = `<span class="ol-icon">${TYPE_ICON[el.type] ?? "•"}</span><span class="ol-label"></span>`;
    (b.querySelector(".ol-label") as HTMLElement).textContent = labelOf(el);
    b.onclick = () => {
      select([el.id]);
      const bx = R.boxOf(el.id);
      if (bx) animateView(viewFor(bx, 120, Math.max(S.view.z, 0.8)));
      drawOutline();
    };
    p.appendChild(b);
  };
  for (const s of [...sections].sort(byPos)) {
    item(s, 0);
    for (const el of list.filter((e) => owner.get(e.id) === s.id).sort(byPos)) item(el, 1);
  }
  for (const el of list.filter((e) => e.type !== "container" && !owner.has(e.id)).sort(byPos)) item(el, 0);
  if (!list.length) p.insertAdjacentHTML("beforeend", `<p class="ol-empty">要素がありません</p>`);
}

// ---------------- 書き出し ----------------

async function cmdExport(format: ExportFormat) {
  const ids = [...S.sel].filter((id) => R.boxOf(id));
  const scope = ids.length ? new Set(ids) : null;
  // 選択範囲は、矢印やステッカーなど付いているものも含める
  if (scope) for (const e of R.visible()) if ((e.type === "arrow" && scope.has(e.from) && scope.has(e.to)) || (e.type === "sticker" && scope.has(e.on))) scope.add(e.id);
  const boxes = (scope ? [...scope] : R.visible().map((e) => e.id)).map((id) => R.boxOf(id)).filter((b): b is Box => !!b);
  const u = boxUnion(boxes);
  if (!u) return toast("書き出すものがありません");
  toast("書き出しています…");
  const sel = new Set(S.sel);
  S.sel.clear();
  drawOverlay();
  try {
    const res = await exportWorld(world, u, format, scope, "#faf9f5");
    const base = (S.board.title || "whiteboard").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
    await io.saveBinary(`${base}.${res.ext}`, res.ext, res.data, res.base64, res.mime);
  } catch (e) {
    toast("書き出せませんでした: " + String((e as Error).message ?? e));
  } finally {
    S.sel = sel;
    drawOverlay();
  }
}

function exportMenu(anchor: HTMLElement) {
  const what = S.sel.size ? "選択範囲" : "このページ";
  openMenu(anchor, [
    { label: `${what}を PNG に`, run: () => cmdExport("png") },
    { label: `${what}を SVG に`, run: () => cmdExport("svg") },
    { label: `${what}を PDF に`, run: () => cmdExport("pdf") },
    "sep",
    { label: "ボードを JSON で保存", key: "Ctrl+Shift+S", run: () => cmdSave(true) },
  ]);
}

// ---------------- 自動バックアップ・最近使ったファイル ----------------

let backupStamp = "";

async function backupTick() {
  if (!S.dirty || io.isArtifact) return;
  const text = serializeBoard(S.board);
  const stamp = String(text.length) + ":" + S.undo.length + ":" + S.board.els.size;
  if (stamp === backupStamp) return;
  backupStamp = stamp;
  try {
    await io.backupWrite(JSON.stringify({ path: S.path, title: S.board.title, at: Date.now(), text }));
  } catch {}
}
setInterval(backupTick, 20_000);

async function clearBackup() {
  backupStamp = "";
  try { await io.backupClear(); } catch {}
}

async function offerRestore() {
  if (io.isArtifact) return;
  let raw: string | null = null;
  try { raw = await io.backupRead(); } catch {}
  if (!raw) return;
  let b: any;
  try { b = JSON.parse(raw); } catch { return; }
  if (!b?.text) return;
  const bar = $("#restore");
  bar.hidden = false;
  $("#restore-msg").textContent = `前回保存していない変更があります（${b.title ?? "無題"}、${new Date(b.at).toLocaleString()}）`;
  $("#restore-yes").onclick = () => {
    bar.hidden = true;
    loadBoard(parseBoard(b.text), b.path ?? null);
    S.dirty = true;
    updateTitleBar();
    toast("復元しました。保存するまでファイルは変わりません");
  };
  $("#restore-no").onclick = () => {
    bar.hidden = true;
    clearBackup();
  };
}

function recentFiles(): { path: string; title: string; at: number }[] {
  try { return JSON.parse(localStorage.getItem("wb.recent") ?? "[]"); } catch { return []; }
}

function addRecent(path: string | null) {
  if (!path) return;
  const list = recentFiles().filter((r) => r.path !== path);
  list.unshift({ path, title: S.board.title, at: Date.now() });
  try { localStorage.setItem("wb.recent", JSON.stringify(list.slice(0, 12))); } catch {}
}

async function openRecent(path: string) {
  if (S.dirty && !(await io.askYesNo("保存していない変更を破棄して開きますか？"))) return;
  try {
    openText(await io.readText(path), path);
  } catch (e) {
    toast("開けませんでした: " + String(e));
    try { localStorage.setItem("wb.recent", JSON.stringify(recentFiles().filter((r) => r.path !== path))); } catch {}
  }
}

function recentMenu(anchor: HTMLElement) {
  const list = recentFiles();
  openMenu(anchor, list.length
    ? list.map((r) => ({ label: `${r.title} — ${r.path.split(/[\\/]/).pop()}`, run: () => openRecent(r.path) }))
    : [{ label: "まだありません", run: () => {}, disabled: true }]);
}

// ---------------- ショートカット一覧 ----------------

const HELP: [string, [string, string][]][] = [
  ["表示", [["Ctrl + ホイール / ピンチ", "拡大・縮小"], ["ホイール / Space+ドラッグ / H", "移動"], ["Ctrl + = / Ctrl + −", "拡大 / 縮小（段階）"], ["Shift + 1", "全体を表示"], ["Shift + 2", "選択範囲に合わせる"], ["Shift + 0", "100%"], ["Ctrl + F", "検索"], ["Ctrl + Shift + O", "要素一覧"]]],
  ["ツール", [["V / H", "選択 / 手のひら"], ["N / R / O / D", "付箋 / ブロック / 楕円 / ひし形"], ["T / F / A", "テキスト / セクション / 矢印"], ["P / E / L", "ペン / 消しゴム / レーザー"]]],
  ["編集", [["ダブルクリック / Enter", "文字を編集"], ["Ctrl + B / Ctrl + I", "太字 / 斜体（編集中）"], ["Ctrl + C / X / V / D", "コピー / 切り取り / 貼り付け / 複製"], ["Alt + ドラッグ", "複製しながら移動"], ["Ctrl を押しながらドラッグ", "吸着しない"], ["Shift + 回転", "15° ずつ"], ["Ctrl + 矢印キー", "隣にブロックを追加"], ["Ctrl + Alt + C / V", "書式のコピー / 貼り付け"], ["Ctrl + G / Ctrl + Shift + G", "グループ化 / 解除"], ["] / [", "最前面 / 最背面"], ["Alt + A / H / D", "左 / 中央 / 右揃え"], ["Alt + W / V / S", "上 / 中央 / 下揃え"], ["Alt + Shift + H / V", "横 / 縦に等間隔"], ["Ctrl + Z / Ctrl + Shift + Z", "元に戻す / やり直す"]]],
  ["マインドマップ", [["Tab", "子を追加"], ["Enter", "兄弟を追加（ルートなら子）"], ["F2 / Shift + Enter", "文字を編集"], ["Alt + ↑ / ↓", "兄弟の中で並べ替え"], ["ノードを別のノードへドラッグ", "付け替え"], ["Delete", "子孫ごと削除"]]],
  ["ファイル・発表", [["Ctrl + S / Ctrl + Shift + S", "保存 / 別名で保存"], ["Ctrl + O", "開く"], ["F5", "発表（セクションごと）"], ["← / → / Space", "前 / 次のスライド"], ["?", "この一覧"]]],
];

function toggleHelp(on: boolean) {
  const h = $("#help");
  h.hidden = !on;
  if (on && !h.childElementCount) {
    const box = document.createElement("div");
    box.className = "help-box";
    box.innerHTML = `<div class="help-head"><b>ショートカット</b><button>×</button></div>`;
    (box.querySelector("button") as HTMLButtonElement).onclick = () => toggleHelp(false);
    const cols = document.createElement("div");
    cols.className = "help-cols";
    for (const [title, rows] of HELP) {
      const sec = document.createElement("section");
      sec.innerHTML = `<h4>${escHtml(title)}</h4>` + rows.map(([k, v]) => `<div class="help-row"><kbd>${escHtml(k)}</kbd><span>${escHtml(v)}</span></div>`).join("");
      cols.appendChild(sec);
    }
    box.appendChild(cols);
    h.appendChild(box);
    h.onclick = (e) => { if (e.target === h) toggleHelp(false); };
  }
}

// ---------------- 発表（プレゼンモード） ----------------

const P = { on: false, slides: [] as Box[], i: 0, laser: false };

function startPresentation() {
  const secs = R.visible().filter((e) => e.type === "container").map((e) => R.boxOf(e.id)).filter((b): b is Box => !!b);
  // 上の行から、行の中は左から
  secs.sort((a, b) => (Math.abs(a.y - b.y) < 60 ? a.x - b.x : a.y - b.y));
  const all = boxUnion(pageBoxes());
  if (!all) return toast("発表するものがありません");
  P.slides = secs.length ? secs : [all];
  P.i = 0;
  P.on = true;
  P.laser = false;
  S.sel.clear();
  togglePlay(true);
  document.body.classList.add("presenting");
  io.setFullscreen(true);
  drawPresentBar();
  setTimeout(() => showSlide(0), 120);
}

function stopPresentation() {
  P.on = false;
  P.laser = false;
  clearLaser();
  document.body.classList.remove("presenting");
  io.setFullscreen(false);
  $("#presentbar").hidden = true;
  togglePlay(false);
  setTimeout(() => fit(true), 120);
}

function showSlide(i: number) {
  P.i = Math.max(0, Math.min(P.slides.length - 1, i));
  animateView(viewFor(P.slides[P.i], 40, 4), 420);
  drawPresentBar();
}

function drawPresentBar() {
  const b = $("#presentbar");
  b.hidden = !P.on;
  if (!P.on) return;
  $("#pb-count").textContent = `${P.i + 1} / ${P.slides.length}`;
  $("#pb-laser").classList.toggle("on", P.laser);
}

function presentKey(e: KeyboardEvent) {
  const k = e.key;
  if (k === "Escape") { e.preventDefault(); return stopPresentation(); }
  if (k === "ArrowRight" || k === "ArrowDown" || k === " " || k === "PageDown" || k === "Enter") { e.preventDefault(); return showSlide(P.i + 1); }
  if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === "Backspace") { e.preventDefault(); return showSlide(P.i - 1); }
  if (k === "Home") return showSlide(0);
  if (k === "End") return showSlide(P.slides.length - 1);
  if (k.toLowerCase() === "l") return toggleLaserTool();
}

$("#pb-prev").onclick = () => showSlide(P.i - 1);
$("#pb-next").onclick = () => showSlide(P.i + 1);
$("#pb-laser").onclick = () => toggleLaserTool();
$("#pb-exit").onclick = () => stopPresentation();

// ---------------- HUD（ズームの操作部・ミニマップ）と上部ボタン ----------------

$("#zoom-out").onclick = () => zoomStep(-1);
$("#zoom-in").onclick = () => zoomStep(1);
$("#zoom-pct").onclick = (e) => { e.stopPropagation(); zoomMenu($("#zoom-pct")); };
$("#zoom-map").onclick = () => { settings.minimap = !settings.minimap; saveSettings(); };
$("#minimap").addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  drag = { kind: "minimap" };
  ($("#minimap") as HTMLElement).setPointerCapture(e.pointerId);
  minimapJump(e);
});
$("#minimap").addEventListener("pointermove", (e) => { if (drag?.kind === "minimap") minimapJump(e); });
$("#minimap").addEventListener("pointerup", () => { if (drag?.kind === "minimap") drag = null; });
$("#export-btn").onclick = (e) => { e.stopPropagation(); exportMenu($("#export-btn")); };
$("#present-btn").onclick = () => startPresentation();
$("#help-btn").onclick = () => toggleHelp(true);
$("#recent-btn").hidden = !io.isTauri;
$("#recent-btn").onclick = (e) => { e.stopPropagation(); recentMenu($("#recent-btn")); };
saveSettings();

// ---------------- AI エージェント ----------------

const host: AgentHost = {
  board: () => S.board,
  page: () => S.page,
  setPage(p) {
    if (p === S.page || !S.board.pages.some((x) => x.id === p && !x.gone)) return;
    gotoPage(p);
  },
  selection: () => [...S.sel],
  editingId: () => editingId,
  viewportWorld() {
    const r = viewport.getBoundingClientRect();
    return { x: -S.view.x / S.view.z, y: -S.view.y / S.view.z, w: r.width / S.view.z, h: r.height / S.view.z };
  },
  dirty: () => S.dirty,
  path: () => S.path,
  begin: () => pushHistory(),
  abort: () => void S.undo.pop(),
  changed(ids, who, count) {
    for (const id of [...S.sel]) if (!S.board.els.has(id)) S.sel.delete(id);
    if (!S.board.pages.some((p) => p.id === S.page && !p.gone)) S.page = firstPage();
    titleInput.value = S.board.title;
    markDirty();
    renderAll();
    flash(ids);
    if (count) toast(`${who} が ${count} 件変更しました（Ctrl+Z で戻せます）`);
  },
  boxOf: (id) => R.boxOf(id),
  arrowPts: (id) => R.arrowPts.get(id),
  visibleIds: () => R.visible().map((e) => e.id),
  domOf: (id) => R.nodes.get(id)?.dom,
  focus(box, sel) {
    const r = viewport.getBoundingClientRect();
    const zf = Math.min((r.width - 120) / Math.max(box.w, 1), (r.height - 120) / Math.max(box.h, 1));
    const z = Math.max(ZMIN, Math.min(S.view.z, zf));
    animateView({ z, x: r.width / 2 - (box.x + box.w / 2) * z, y: r.height / 2 - (box.y + box.h / 2) * z });
    if (sel) select(sel);
  },
  drawClaims: () => drawOverlay(),
  openText(text, path) {
    loadBoard(parseBoard(text), path);
  },
  async readText(path) {
    if (!io.isTauri) throw new Error(sync ? "アーティファクト版ではファイルを開けません。JSON はユーザーに「開く」で読み込んでもらってください" : "ブラウザ版ではファイルを開けません");
    return io.readText(path);
  },
  async save(path) {
    if (sync) return "（アーティファクトのデータベースに自動で保存されます）";
    if (!io.isTauri) throw new Error("ブラウザ版では保存できません");
    const p = path ?? S.path;
    if (!p) throw new Error("まだ保存先がありません。path を指定してください");
    await io.writeText(p, serializeBoard(S.board));
    S.path = p;
    S.dirty = false;
    updateTitleBar();
    toast("エージェントが保存しました");
    return p;
  },
  newBoard(title) {
    const b = emptyBoard();
    if (title) b.title = title;
    loadBoard(b, null);
    if (sync) markDirty();
  },
  insertOrder: (el) => insertOrder(el),
  relayout: () => void DG.relayoutAll(S.board),
  diagramFromOutline(kind, outline, at) {
    const tree = DG.parseOutline(outline);
    if (!tree) throw new Error("outline が空です");
    const els = DG.createFromOutline(S.board, kind, tree, at ?? centerWorld());
    if (!els.length) throw new Error(`kind "${kind}" はありません（使えるもの: ${Object.keys(DG.KINDS).join(", ")}）`);
    return els;
  },
};

agent = new Agent(host);
try {
  agent.enabled = localStorage.getItem("wb.agent.enabled") !== "0";
  agent.readOnly = localStorage.getItem("wb.agent.readonly") === "1";
} catch {}
agent.onActivity = () => {
  drawAgentButton();
  if (!$("#ai-panel").hidden) drawAgentLog();
};
setInterval(() => {
  drawAgentButton();
  if (agent?.claims.size) drawOverlay();
}, 5000);

/** 変わった要素を一瞬光らせる */
function flash(ids: string[]) {
  for (const id of ids) {
    const d = R.nodes.get(id)?.dom;
    if (!d) continue;
    d.classList.remove("agent-flash");
    void d.offsetWidth;
    d.classList.add("agent-flash");
  }
}

let agentInfo: { url: string; token: string; exe: string; config: string } | null = null;

function drawAgentButton() {
  const dot = $("#ai-dot");
  const a = agent!;
  dot.className = !a.enabled ? "off" : chat?.running || Date.now() - a.lastSeen < 15_000 ? "live" : "idle";
  $("#ai-btn").title = !a.enabled ? "エージェント接続: オフ" : a.lastClient ? `最後の接続: ${a.lastClient}` : "エージェント接続: 待機中";
}

function copyBtn(text: string) {
  const b = document.createElement("button");
  b.textContent = "コピー";
  b.onclick = () => navigator.clipboard.writeText(text).then(() => toast("コピーしました"), () => toast("コピーできませんでした"));
  return b;
}

function drawAgentPanel() {
  const p = $("#ai-panel");
  const a = agent!;
  p.replaceChildren();
  const h = document.createElement("h3");
  h.textContent = "AI エージェント";
  p.appendChild(h);

  const toggle = (label: string, on: boolean, fn: (v: boolean) => void) => {
    const l = document.createElement("label");
    l.className = "ai-toggle";
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = on;
    c.onchange = () => { fn(c.checked); drawAgentPanel(); drawAgentButton(); };
    l.append(c, document.createTextNode(" " + label));
    p.appendChild(l);
  };
  toggle("エージェントの接続を許可", a.enabled, (v) => { a.enabled = v; try { localStorage.setItem("wb.agent.enabled", v ? "1" : "0"); } catch {} });
  toggle("読み取り専用（書き込みを拒否）", a.readOnly, (v) => { a.readOnly = v; try { localStorage.setItem("wb.agent.readonly", v ? "1" : "0"); } catch {} });

  const sec = (title: string) => {
    const t = document.createElement("div");
    t.className = "ai-sec";
    t.textContent = title;
    p.appendChild(t);
  };
  const snippet = (label: string, text: string) => {
    const row = document.createElement("div");
    row.className = "ai-snip";
    const l = document.createElement("div");
    l.className = "ai-snip-label";
    l.textContent = label;
    l.appendChild(copyBtn(text));
    const pre = document.createElement("pre");
    pre.textContent = text;
    row.append(l, pre);
    p.appendChild(row);
  };

  if (io.isArtifact) {
    drawChat(p, sec);
    sec("チャットの Claude から");
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = "claude.ai のチャットで、このアーティファクトのリンクを付けて頼むと、Claude はアーティファクトのデータベース（db_get / db_list / db_write）でこのボードを直接編集します。開いている画面にはすぐ反映され、Ctrl+Z で戻せます。上の切り替えは、このパネルの Claude だけに効きます。";
    p.appendChild(n);
    snippet("頼み方の例", "このアーティファクトのホワイトボードに、〇〇の流れ図を追加して: <アーティファクトのリンク>");
  } else sec("接続のしかた（MCP）");
  if (io.isArtifact) {
    // 外から MCP で接続する方法はない
  } else if (!io.isTauri) {
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = "ブラウザ版では外部から接続できません。デスクトップアプリ（Tauri）で使えます。";
    p.appendChild(n);
  } else if (!agentInfo) {
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = "MCP サーバを起動できませんでした。ポート 47821〜47830 が使われていないか確認してください。";
    p.appendChild(n);
  } else {
    snippet("Claude Code（HTTP）", `claude mcp add --transport http whiteboard ${agentInfo.url} --header "Authorization: Bearer ${agentInfo.token}"`);
    snippet("Claude Desktop など（stdio、未起動なら自動で起動）", JSON.stringify({ mcpServers: { whiteboard: { command: agentInfo.exe, args: ["--mcp-stdio"] } } }, null, 2));
    snippet("その他の HTTP クライアント", `URL: ${agentInfo.url}\nヘッダ: Authorization: Bearer ${agentInfo.token}`);
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = `設定ファイル: ${agentInfo.config}`;
    p.appendChild(n);
  }

  sec("最近の操作");
  const ul = document.createElement("ul");
  ul.className = "ai-log";
  ul.id = "ai-log";
  p.appendChild(ul);
  drawAgentLog();
}

function drawAgentLog() {
  const ul = document.getElementById("ai-log");
  if (!ul) return;
  ul.replaceChildren();
  const a = agent!;
  if (!a.log.length) {
    const li = document.createElement("li");
    li.textContent = "まだありません";
    ul.appendChild(li);
  }
  for (const e of a.log.slice(0, 20)) {
    const li = document.createElement("li");
    li.className = e.ok ? "" : "ng";
    li.textContent = `${new Date(e.at).toLocaleTimeString()}  ${e.who}  ${e.tool}${e.summary ? "  " + e.summary : ""}`;
    ul.appendChild(li);
  }
}

// ---------- アーティファクト版: パネルの中で Claude に頼む ----------

let chat: PageChat | null = null;
let chatBox: HTMLDivElement | null = null; // 作り直さず使い回す（入力中の文字を消さないため）
let chatSampleChecked = false;

async function initChat() {
  if (chatSampleChecked) return;
  chatSampleChecked = true;
  const sample = await io.cap<any>("sample");
  if (!sample) return;
  chat = new PageChat(agent!, sample, () => { drawChatLog(); drawAgentButton(); });
  if (!$("#ai-panel").hidden) drawAgentPanel();
}

function drawChat(p: HTMLElement, sec: (t: string) => void) {
  sec("このパネルで Claude に頼む");
  if (!chat || chat.disabled) {
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = !chatSampleChecked ? "準備中…" : chat?.disabled ? "この表示では、ページから Claude を使えません。" : "この表示では、ページから Claude を使えません（claude.ai の中で開いてください）。";
    p.appendChild(n);
    return;
  }
  if (!chatBox) {
    chatBox = document.createElement("div");
    const log = document.createElement("div");
    log.className = "ai-chat";
    log.id = "ai-chat-log";
    const row = document.createElement("div");
    row.className = "ai-chat-row";
    const ta = document.createElement("textarea");
    ta.placeholder = "例: 選んでいるブロックの右に、次の工程を 3 つ矢印でつないで";
    ta.rows = 2;
    const go = document.createElement("button");
    go.className = "primary";
    go.id = "ai-chat-go";
    const send = () => {
      if (chat!.running) return chat!.stop();
      const t = ta.value.trim();
      if (!t) return;
      ta.value = "";
      void chat!.send(t);
    };
    go.onclick = send;
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation(); // ボードのショートカットに渡さない
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    const clr = document.createElement("button");
    clr.textContent = "消去";
    clr.title = "会話を消す";
    clr.onclick = () => chat!.clear();
    row.append(ta, go, clr);
    const note = document.createElement("p");
    note.className = "ai-note";
    note.textContent = "あなたの Claude の利用枠を使います。最初に許可を求められます。";
    chatBox.append(log, row, note);
  }
  p.appendChild(chatBox);
  drawChatLog();
}

function drawChatLog() {
  const log = document.getElementById("ai-chat-log");
  const go = document.getElementById("ai-chat-go");
  if (go) go.textContent = chat?.running ? "停止" : "送信";
  if (!log || !chat) return;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.replaceChildren(...chat.msgs.map((m) => {
    const d = document.createElement("div");
    d.className = `ai-msg ${m.role}`;
    d.textContent = m.role === "tool" ? "⚙ " + m.text : m.text;
    return d;
  }));
  if (atEnd) log.scrollTop = log.scrollHeight;
}

$("#ai-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const p = $("#ai-panel");
  p.hidden = !p.hidden;
  if (!p.hidden) {
    drawAgentPanel();
    if (io.isArtifact) void initChat();
  }
});
document.addEventListener("pointerdown", (e) => {
  const p = $("#ai-panel");
  if (!p.hidden && !(e.target as HTMLElement).closest("#ai-panel, #ai-btn")) p.hidden = true;
});

// Rust の MCP サーバから中継される要求を処理する
if (io.isTauri) {
  (async () => {
    const { listen } = await import("@tauri-apps/api/event");
    const { invoke } = await import("@tauri-apps/api/core");
    await listen<{ id: number; method: string; params: any; client: string }>("agent://request", async (ev) => {
      const { id, method, params, client } = ev.payload;
      let result: any;
      try {
        result = await agent!.handle(method, params, client);
      } catch (e) {
        result = { __error: String((e as Error).message ?? e) };
      }
      await invoke("agent_reply", { id, result });
    });
    try {
      agentInfo = await invoke("agent_info");
    } catch {
      agentInfo = null;
    }
    await invoke("agent_ready");
  })();
}
if (import.meta.env.DEV || new URLSearchParams(location.search).has("debug")) (window as any).__agent = agent;
drawAgentButton();

io.onCloseRequested(() => S.dirty);

// ---------------- アーティファクト版（データベースと同期） ----------------

const SYNC_TEXT: Record<SyncStatus, string> = {
  connecting: "読み込み中…",
  syncing: "保存中…",
  synced: "保存済み",
  offline: "接続できません",
  readonly: "閲覧のみ",
  error: "保存できません",
};

function setSync(st: SyncStatus, detail?: string) {
  const el = $("#sync");
  el.hidden = false;
  el.textContent = SYNC_TEXT[st] + (detail && st === "syncing" ? ` ${detail}` : "");
  el.title = detail ?? "";
  el.classList.toggle("bad", st === "offline" || st === "error");
  if (st === "synced" || st === "readonly") {
    S.dirty = false;
    updateTitleBar();
  }
  if (st === "error" && detail) toast(detail);
}

async function startArtifact() {
  setBlobServed(true);
  // ファイルの代わりに、アーティファクトのデータベースに自動で保存する
  const btn = (cmd: string) => document.querySelector<HTMLButtonElement>(`#topbar [data-cmd="${cmd}"]`)!;
  btn("save").textContent = "JSON";
  btn("save").title = "JSON ファイルに書き出す（Ctrl+S）";
  btn("open").title = "JSON を読み込んで、このボードを置き換える (Ctrl+O)";
  btn("new").title = "ボードを空にする";
  btn("saveAs").hidden = true;
  $("#empty p").textContent = "ボードは空です。「開く」で書き出しファイル（.json）を読み込むか、チャットの Claude にこのアーティファクトのボードを編集するよう頼めます。";
  setSync("connecting");

  const db = await io.cap("db");
  if (!db) {
    setSync("error", "データベースを使えないため、このボードは保存されません");
    return;
  }
  const [assets, user] = await Promise.all([io.cap("assets"), io.cap<any>("user")]);
  let remoteStates = new Map<string, any>();
  sync = new ArtifactSync(db, assets, {
    board: () => S.board,
    busy: () => !!drag || !!editor,
    loaded(b) {
      loadBoard(b, null);
    },
    beforeRemote() {
      pushHistory();
      remoteStates = new Map([...S.board.els].map(([id, e]) => [id, e.state]));
    },
    afterRemote(ids, count) {
      for (const [id, e] of S.board.els) if (e.type === "html" && remoteStates.get(id) !== e.state) R.pushState(id, e.state);
      for (const id of [...S.sel]) if (!S.board.els.has(id)) S.sel.delete(id);
      if (!S.board.pages.some((p) => p.id === S.page && !p.gone)) S.page = firstPage();
      titleInput.value = S.board.title;
      updateTitleBar();
      renderAll();
      flash(ids);
      if (count) toast(`ボードが ${count} 件更新されました（Ctrl+Z で戻せます）`);
    },
    claim: (id, data) => agent?.externalClaim(id, data, "Claude"),
    status: setSync,
    insertOrder: (el) => insertOrder(el),
    toast,
  });
  try {
    if (user && (await user.can?.("data.write")) === false) sync.readOnly = true;
  } catch {}
  sync.start();
}

(async () => {
  renderAll();
  fit();
  if (io.isArtifact) return void startArtifact();
  offerRestore();
  const p = await io.initialFile();
  if (p) {
    try {
      openText(await io.readText(p), p);
    } catch (e) {
      toast("開けませんでした: " + String(e));
    }
  } else if (new URLSearchParams(location.search).has("sample")) {
    openText(sampleText, null);
  }
})();
if (import.meta.env.DEV || new URLSearchParams(location.search).has("debug")) Object.assign(window as any, { __S: S, __wb: { backupTick, offerRestore, settings, P, exportWorld, world, R } });
