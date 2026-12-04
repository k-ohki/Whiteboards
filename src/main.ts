// Whiteboard Player — Claude Whiteboard の書き出しを再生・編集するアプリ

import { Board, El, emptyBoard, parseBoard, serializeBoard, pageOf, nextId, snapshot, restore, Snapshot, Pt } from "./model";
import { Renderer } from "./render";
import { Box, boxUnion, intersects, contains } from "./geometry";
import { FILLS, INKS, FILL_NAMES, INK_NAMES, textSize } from "./theme";
import * as io from "./io";
import { Agent, AgentHost } from "./agent";
import sampleText from "../samples/sample.whiteboard.json?raw";

// ---------------- 状態 ----------------

type Tool = "select" | "hand" | "sticky" | "rect" | "ellipse" | "diamond" | "text" | "section" | "arrow" | "pen" | "image";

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
};

const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!;
const viewport = $("#viewport");
const world = $("#world");
const overlay = $("#overlay");
const marqueeEl = $("#marquee");
const titleInput = $<HTMLInputElement>("#title");
let agent: Agent | null = null;
let editingId: string | null = null;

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
  R.playMode = S.play;
  R.render();
  applyView();
  drawOverlay();
  drawProps();
  drawPages();
  drawTools();
  $("#empty").hidden = S.board.els.size > 0;
}

function applyView() {
  const { x, y, z } = S.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  viewport.style.backgroundPosition = `${x}px ${y}px`;
  viewport.style.backgroundSize = `${24 * z}px ${24 * z}px`;
  $("#zoom").textContent = `${Math.round(z * 100)}%`;
}

function toScreen(b: Box): Box {
  const { x, y, z } = S.view;
  return { x: b.x * z + x, y: b.y * z + y, w: b.w * z, h: b.h * z };
}

function toWorld(clientX: number, clientY: number): Pt {
  const r = viewport.getBoundingClientRect();
  return [(clientX - r.left - S.view.x) / S.view.z, (clientY - r.top - S.view.y) / S.view.z];
}

function drawOverlay() {
  overlay.replaceChildren();
  drawClaimFrames();
  if (S.play) return;
  const ids = [...S.sel].filter((id) => S.board.els.has(id) && pageOf(S.board.els.get(id)!) === S.page);
  for (const id of ids) {
    const el = S.board.els.get(id)!;
    if (el.type === "arrow") {
      const pts = R.arrowPts.get(id);
      if (!pts) continue;
      for (const [i, p] of [[0, pts[0]], [1, pts[pts.length - 1]]] as [number, Pt][]) {
        const h = document.createElement("div");
        h.className = "handle end";
        const s = toScreen({ x: p[0], y: p[1], w: 0, h: 0 });
        h.style.left = `${s.x}px`;
        h.style.top = `${s.y}px`;
        h.dataset.end = i === 0 ? "from" : "to";
        h.dataset.id = id;
        overlay.appendChild(h);
      }
      continue;
    }
    const b = R.boxOf(id);
    if (!b) continue;
    const s = toScreen(b);
    const r = document.createElement("div");
    r.className = "sel-rect" + (el.locked ? " locked" : "");
    Object.assign(r.style, { left: `${s.x}px`, top: `${s.y}px`, width: `${s.w}px`, height: `${s.h}px` });
    overlay.appendChild(r);
  }
  // リサイズの持ち手（1 つだけ選んでいるとき）
  if (ids.length === 1) {
    const el = S.board.els.get(ids[0])!;
    const handles = resizeHandlesFor(el);
    const b = R.boxOf(el.id);
    if (b && handles.length && !el.locked) {
      const s = toScreen(b);
      for (const hd of handles) {
        const h = document.createElement("div");
        h.className = `handle rs rs-${hd}`;
        h.dataset.handle = hd;
        h.dataset.id = el.id;
        const hx = hd.includes("w") ? s.x : hd.includes("e") ? s.x + s.w : s.x + s.w / 2;
        const hy = hd.includes("n") ? s.y : hd.includes("s") ? s.y + s.h : s.y + s.h / 2;
        h.style.left = `${hx}px`;
        h.style.top = `${hy}px`;
        overlay.appendChild(h);
      }
    }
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
  titleInput.value = b.title;
  updateTitleBar();
  renderAll();
  fit();
  // スケッチの高さ確定後にもう一度合わせる
  setTimeout(() => { renderAll(); fit(); }, 400);
}

function openText(text: string, path: string | null) {
  try {
    loadBoard(parseBoard(text), path);
    toast(`${S.board.els.size} 個の要素を読み込みました`);
  } catch (e) {
    toast("読み込めませんでした: " + (e as Error).message);
  }
}

async function cmdOpen() {
  if (S.dirty && !(await io.askYesNo("保存していない変更を破棄して開きますか？"))) return;
  const r = await io.pickOpen();
  if (r) openText(r.text, r.path);
}

async function cmdNew() {
  if (S.dirty && !(await io.askYesNo("保存していない変更を破棄しますか？"))) return;
  loadBoard(emptyBoard(), null);
}

function suggestedName() {
  return (S.board.title || "whiteboard").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) + ".json";
}

async function cmdSave(as = false) {
  const text = serializeBoard(S.board);
  if (!io.isTauri) {
    io.download(suggestedName(), text);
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
    toast("保存しました");
  } catch (e) {
    toast("保存できませんでした: " + String(e));
  }
}

function updateTitleBar() {
  $("#dirty").classList.toggle("on", S.dirty);
  const name = S.path ? S.path.split(/[\\/]/).pop() : "未保存";
  io.setWindowTitle(`${S.dirty ? "● " : ""}${S.board.title} — ${name}`);
}

// ---------------- 表示 ----------------

function pageBoxes(): Box[] {
  const out: Box[] = [];
  for (const el of R.visible()) {
    const b = R.boxOf(el.id);
    if (b) out.push(b);
  }
  return out;
}

function fit() {
  const u = boxUnion(pageBoxes());
  const r = viewport.getBoundingClientRect();
  if (!u || r.width === 0) {
    S.view = { x: r.width / 2, y: r.height / 3, z: 1 };
  } else {
    const pad = 60;
    const z = Math.min(1.5, Math.max(0.05, Math.min((r.width - pad * 2) / Math.max(u.w, 1), (r.height - pad * 2) / Math.max(u.h, 1))));
    S.view = { z, x: (r.width - u.w * z) / 2 - u.x * z, y: (r.height - u.h * z) / 2 - u.y * z };
  }
  applyView();
  drawOverlay();
}

function centerOn(b: Box) {
  const r = viewport.getBoundingClientRect();
  S.view.x = r.width / 2 - (b.x + b.w / 2) * S.view.z;
  S.view.y = r.height / 2 - (b.y + b.h / 2) * S.view.z;
  applyView();
  drawOverlay();
}

function zoomAt(factor: number, cx: number, cy: number) {
  const z = Math.min(8, Math.max(0.05, S.view.z * factor));
  const k = z / S.view.z;
  S.view.x = cx - (cx - S.view.x) * k;
  S.view.y = cy - (cy - S.view.y) * k;
  S.view.z = z;
  applyView();
  drawOverlay();
  hideEditor(true);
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

function showEditor(rect: Box, value: string, opts: { fontSize: number; align?: string; multiline?: boolean; placeholder?: string }, onCommit: (v: string) => void) {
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
    case "note":
      return showEditor(box, el.text ?? "", { fontSize: textSize(el.size, 15), align: el.textAlign ?? (el.type === "shape" ? "center" : "left"), multiline: true }, (v) => done("text", v));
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

type Drag =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
  | { kind: "move"; start: Pt; orig: Map<string, any>; pushed: boolean }
  | { kind: "marquee"; start: Pt; add: boolean; base: Set<string> }
  | { kind: "resize"; id: string; handle: string; start: Pt; orig: El; box: Box; pushed: boolean }
  | { kind: "end"; id: string; end: "from" | "to"; pushed: boolean }
  | { kind: "create"; tool: Tool; start: Pt; id: string | null }
  | { kind: "pen"; id: string; origin: Pt }
  | { kind: "arrow"; from: string | Pt; id: string | null; start: Pt };

let drag: Drag | null = null;
let spaceDown = false;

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

viewport.addEventListener("pointerdown", (e) => {
  if (editor && e.target === editor) return;
  hideEditor(true);
  viewport.focus();
  const [wx, wy] = toWorld(e.clientX, e.clientY);

  if (e.button === 1 || spaceDown || S.tool === "hand" || (S.play && !hitElement(e.target))) {
    drag = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y };
    viewport.setPointerCapture(e.pointerId);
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

  const handle = (e.target as HTMLElement).closest?.(".handle") as HTMLElement | null;
  if (handle) {
    const id = handle.dataset.id!;
    if (handle.dataset.end) {
      drag = { kind: "end", id, end: handle.dataset.end as "from" | "to", pushed: false };
    } else {
      const el = S.board.els.get(id)!;
      drag = { kind: "resize", id, handle: handle.dataset.handle!, start: [wx, wy], orig: structuredClone(el), box: R.boxOf(id)!, pushed: false };
    }
    viewport.setPointerCapture(e.pointerId);
    return;
  }

  if (S.tool === "pen") {
    const [id] = nextId(S.board);
    pushHistory();
    addElements([{ id, type: "stroke", x: Math.round(wx), y: Math.round(wy), points: [0, 0], color: S.penColor, width: 4 }]);
    drag = { kind: "pen", id, origin: [Math.round(wx), Math.round(wy)] };
    viewport.setPointerCapture(e.pointerId);
    markDirty();
    renderAll();
    return;
  }

  if (S.tool === "arrow") {
    const el = elementAt(e.clientX, e.clientY);
    drag = { kind: "arrow", from: el ? el.id : [Math.round(wx), Math.round(wy)], id: null, start: [wx, wy] };
    viewport.setPointerCapture(e.pointerId);
    return;
  }

  if (S.tool !== "select") {
    drag = { kind: "create", tool: S.tool, start: [wx, wy], id: null };
    viewport.setPointerCapture(e.pointerId);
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
    const orig = new Map<string, any>();
    for (const id of movingSet()) {
      const m = S.board.els.get(id)!;
      orig.set(id, { x: m.x, y: m.y, from: structuredClone(m.from), to: structuredClone(m.to) });
    }
    drag = { kind: "move", start: [wx, wy], orig, pushed: false };
    viewport.setPointerCapture(e.pointerId);
    return;
  }

  drag = { kind: "marquee", start: [e.clientX, e.clientY], add: e.shiftKey, base: new Set(e.shiftKey ? S.sel : []) };
  if (!e.shiftKey) select([]);
  viewport.setPointerCapture(e.pointerId);
});

viewport.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const [wx, wy] = toWorld(e.clientX, e.clientY);
  switch (drag.kind) {
    case "pan":
      S.view.x = drag.vx + e.clientX - drag.sx;
      S.view.y = drag.vy + e.clientY - drag.sy;
      applyView();
      drawOverlay();
      break;
    case "move": {
      const dx = Math.round(wx - drag.start[0]), dy = Math.round(wy - drag.start[1]);
      if (!drag.pushed) {
        if (Math.hypot(dx, dy) < 3) return;
        pushHistory();
        drag.pushed = true;
      }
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
      doResize(drag, wx, wy, e.shiftKey);
      break;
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
        if (Math.hypot(wx - sx, wy - sy) < 4) return;
        drag.id = createAt(drag.tool, sx, sy, 10, 10);
      }
      const el = S.board.els.get(drag.id!);
      if (!el) return;
      el.x = Math.round(Math.min(sx, wx));
      el.y = Math.round(Math.min(sy, wy));
      if (el.type === "text") el.wrap = Math.max(40, Math.round(Math.abs(wx - sx)));
      else {
        el.w = Math.max(20, Math.round(Math.abs(wx - sx)));
        el.h = Math.max(20, Math.round(Math.abs(wy - sy)));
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
        if (Math.hypot(wx - drag.start[0], wy - drag.start[1]) < 6) return;
        const [id] = nextId(S.board);
        pushHistory();
        addElements([{ id, type: "arrow", from: drag.from, to: [Math.round(wx), Math.round(wy)] } as El]);
        drag.id = id;
        markDirty();
      }
      const el = S.board.els.get(drag.id)!;
      const tgt = elementAt(e.clientX, e.clientY);
      el.to = tgt && tgt.id !== el.from ? tgt.id : [Math.round(wx), Math.round(wy)];
      R.render();
      break;
    }
  }
});

viewport.addEventListener("pointerup", (e) => {
  const d = drag;
  drag = null;
  viewport.classList.remove("panning");
  marqueeEl.hidden = true;
  if (!d) return;
  const [wx, wy] = toWorld(e.clientX, e.clientY);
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
    case "arrow":
      if (d.id) {
        select([d.id]);
        S.tool = "select";
      }
      renderAll();
      break;
    case "pen":
      renderAll();
      break;
    case "move":
    case "resize":
      renderAll();
      break;
    default:
      drawProps();
  }
  void wx;
  void wy;
});

function createAt(tool: Tool, x: number, y: number, w?: number, h?: number): string | null {
  const [id] = nextId(S.board);
  let el: El;
  const X = Math.round(x), Y = Math.round(y);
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

function doResize(d: Extract<Drag, { kind: "resize" }>, wx: number, wy: number, keepRatio: boolean) {
  const el = S.board.els.get(d.id);
  if (!el) return;
  if (!d.pushed) {
    pushHistory();
    d.pushed = true;
  }
  const o = d.orig, b = d.box, hd = d.handle;
  let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
  if (hd.includes("w")) x1 = Math.min(wx, x2 - 20);
  if (hd.includes("e")) x2 = Math.max(wx, x1 + 20);
  if (hd.includes("n")) y1 = Math.min(wy, y2 - 20);
  if (hd.includes("s")) y2 = Math.max(wy, y1 + 20);
  const imageRatio = el.type === "image" && hd.length === 2;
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
  const nw = Math.round(x2 - x1), nh = Math.round(y2 - y1);
  switch (el.type) {
    case "text":
      el.x = Math.round(x1);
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
      if (typeof el.sketch !== "string") {
        el.y = Math.round(y1);
        el.h = nh;
      }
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

viewport.addEventListener("dblclick", (e) => {
  if (S.play) return;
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
    if ((e.target as HTMLElement).closest?.(".inline-editor")) return;
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
    } else {
      S.view.x -= e.deltaX;
      S.view.y -= e.deltaY;
      applyView();
      drawOverlay();
      hideEditor(true);
    }
  },
  { passive: false },
);

// ---------------- キーボード ----------------

window.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, select")) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (k === " ") {
    spaceDown = true;
    viewport.classList.add("grab");
    e.preventDefault();
    return;
  }
  if (mod && k === "s") { e.preventDefault(); return void cmdSave(e.shiftKey); }
  if (mod && k === "o") { e.preventDefault(); return void cmdOpen(); }
  if (mod && k === "z") { e.preventDefault(); return e.shiftKey ? undoRedo(S.redo, S.undo) : undoRedo(S.undo, S.redo); }
  if (mod && k === "y") { e.preventDefault(); return undoRedo(S.redo, S.undo); }
  if (S.play) {
    if (k === "escape") togglePlay(false);
    return;
  }
  if (mod && k === "a") { e.preventDefault(); return select(R.visible().map((x) => x.id)); }
  if (mod && k === "c") { copySel(); return; }
  if (mod && k === "x") { copySel(); cmdDelete(); return; }
  if (mod && k === "d") { e.preventDefault(); return cmdDuplicate(); }
  if (mod && k === "g") { e.preventDefault(); return cmdGroup(!e.shiftKey); }
  if (mod && (k === "=" || k === "+")) { e.preventDefault(); return zoomAt(1.2, viewport.clientWidth / 2, viewport.clientHeight / 2); }
  if (mod && k === "-") { e.preventDefault(); return zoomAt(1 / 1.2, viewport.clientWidth / 2, viewport.clientHeight / 2); }
  if (mod && k === "0") { e.preventDefault(); S.view.z = 1; return fit(); }
  if (mod) return;
  if (k === "delete" || k === "backspace") { e.preventDefault(); return cmdDelete(); }
  if (k === "escape") { S.tool = "select"; R.live.clear(); select([]); return renderAll(); }
  if (e.shiftKey && (k === "!" || e.code === "Digit1")) return fit();
  if (k === "]") return cmdOrder(true);
  if (k === "[") return cmdOrder(false);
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
        } else {
          el.x = (el.x ?? 0) + arrows[k][0] * step;
          el.y = (el.y ?? 0) + arrows[k][1] * step;
        }
      }
    });
  }
  const toolKeys: Record<string, Tool> = { v: "select", h: "hand", n: "sticky", r: "rect", o: "ellipse", d: "diamond", t: "text", f: "section", a: "arrow", p: "pen" };
  if (toolKeys[k]) { S.tool = toolKeys[k]; drawTools(); return; }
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
    if (S.dirty && !(await io.askYesNo("保存していない変更を破棄して開きますか？"))) return;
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
      S.tool = t;
      drawTools();
    };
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
    b.onclick = () => {
      if (S.page === p.id) return;
      S.page = p.id;
      S.sel.clear();
      R.live.clear();
      renderAll();
      fit();
    };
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
    S.page = id;
    renderAll();
    fit();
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
$("#open-sample").addEventListener("click", (e) => { e.stopPropagation(); openText(sampleText, null); });
$("#empty").addEventListener("pointerdown", (e) => e.stopPropagation());
document.addEventListener("wb:layout", () => drawOverlay());
window.addEventListener("resize", () => drawOverlay());
viewport.tabIndex = 0;

// ---------------- AI エージェント ----------------

const host: AgentHost = {
  board: () => S.board,
  page: () => S.page,
  setPage(p) {
    if (p === S.page || !S.board.pages.some((x) => x.id === p && !x.gone)) return;
    S.page = p;
    S.sel.clear();
    R.live.clear();
    renderAll();
    fit();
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
    for (const id of ids) {
      const d = R.nodes.get(id)?.dom;
      if (!d) continue;
      d.classList.remove("agent-flash");
      void d.offsetWidth;
      d.classList.add("agent-flash");
    }
    if (count) toast(`${who} が ${count} 件変更しました（Ctrl+Z で戻せます）`);
  },
  boxOf: (id) => R.boxOf(id),
  arrowPts: (id) => R.arrowPts.get(id),
  visibleIds: () => R.visible().map((e) => e.id),
  domOf: (id) => R.nodes.get(id)?.dom,
  focus(box, sel) {
    const r = viewport.getBoundingClientRect();
    const zf = Math.min((r.width - 120) / Math.max(box.w, 1), (r.height - 120) / Math.max(box.h, 1));
    if (zf < S.view.z) S.view.z = Math.max(0.05, zf);
    centerOn(box);
    if (sel) select(sel);
  },
  drawClaims: () => drawOverlay(),
  openText(text, path) {
    loadBoard(parseBoard(text), path);
  },
  async readText(path) {
    if (!io.isTauri) throw new Error("ブラウザ版ではファイルを開けません");
    return io.readText(path);
  },
  async save(path) {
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
  },
  insertOrder: (el) => insertOrder(el),
};

agent = new Agent(host);
try {
  agent.enabled = localStorage.getItem("wb.agent.enabled") !== "0";
  agent.readOnly = localStorage.getItem("wb.agent.readonly") === "1";
} catch {}
agent.onActivity = () => {
  drawAgentButton();
  if (!$("#ai-panel").hidden) drawAgentPanel();
};
setInterval(() => {
  drawAgentButton();
  if (agent?.claims.size) drawOverlay();
}, 5000);

let agentInfo: { url: string; token: string; exe: string; config: string } | null = null;

function drawAgentButton() {
  const dot = $("#ai-dot");
  const a = agent!;
  dot.className = !a.enabled ? "off" : Date.now() - a.lastSeen < 15_000 ? "live" : "idle";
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

  sec("接続のしかた（MCP）");
  if (!io.isTauri) {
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
  if (!a.log.length) {
    const n = document.createElement("p");
    n.className = "ai-note";
    n.textContent = "まだありません";
    p.appendChild(n);
  }
  const ul = document.createElement("ul");
  ul.className = "ai-log";
  for (const e of a.log.slice(0, 20)) {
    const li = document.createElement("li");
    li.className = e.ok ? "" : "ng";
    li.textContent = `${new Date(e.at).toLocaleTimeString()}  ${e.who}  ${e.tool}${e.summary ? "  " + e.summary : ""}`;
    ul.appendChild(li);
  }
  p.appendChild(ul);
}

$("#ai-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const p = $("#ai-panel");
  p.hidden = !p.hidden;
  if (!p.hidden) drawAgentPanel();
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

(async () => {
  renderAll();
  fit();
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
if (import.meta.env.DEV || new URLSearchParams(location.search).has("debug")) (window as any).__S = S;
