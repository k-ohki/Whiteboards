// AI エージェント向けの操作口。
//
// Claude Whiteboard と同じ考え方で、ボードを「パス → ドキュメント」の
// ストアとして見せる（board/meta, board/pages, elements/<id>, board/claim-<id>, comments/<id>）。
// ドキュメントごとにバージョンを持ち、既存ドキュメントへの書き込みには ifVersion が必要。
// 人の編集とエージェントの編集がぶつかったら、書き込みは拒否される。
//
// MCP のツール（tools/list, tools/call）はここで定義し、Rust の MCP サーバが中継する。

import type { Board, El, Pt } from "./model";
import type { Box } from "./geometry";
import { boxUnion, intersects, contains } from "./geometry";
import { GUIDE } from "./agent-guide";

export interface AgentHost {
  board(): Board;
  page(): string;
  setPage(p: string): void;
  selection(): string[];
  editingId(): string | null;
  viewportWorld(): Box;
  dirty(): boolean;
  path(): string | null;
  /** 変更前の状態を履歴に積む */
  begin(): void;
  /** begin 以降の変更を取り消し、履歴からも外す */
  abort(): void;
  /** 変更の後始末（再描画・未保存マーク・変更箇所の強調） */
  changed(ids: string[], who: string, count: number): void;
  boxOf(id: string): Box | null;
  arrowPts(id: string): Pt[] | undefined;
  visibleIds(): string[];
  domOf(id: string): HTMLElement | undefined;
  focus(box: Box, select?: string[]): void;
  drawClaims(): void;
  openText(text: string, path: string | null): void;
  readText(path: string): Promise<string>;
  save(path?: string): Promise<string>;
  newBoard(title?: string): void;
  insertOrder(el: El): void;
  /** 自動レイアウト図を配置し直す（書き込みの直後、version を確定する前に呼ぶ） */
  relayout?(): void;
  /** アウトラインから自動レイアウト図の要素を作る（ボードには入れない） */
  diagramFromOutline?(kind: string, outline: string, at?: Pt): El[];
}

export interface Claim {
  id: string;
  data: { x?: number; y?: number; w?: number; h?: number; page?: string; ids?: string[] };
  who: string;
  at: number;
}

export interface LogEntry {
  at: number;
  who: string;
  tool: string;
  summary: string;
  ok: boolean;
}

const ID_RE = /^[A-Za-z0-9_.~:@+-]{1,40}$/;
const PATH_RE = /^[A-Za-z0-9_.~:@+-]+(\/[A-Za-z0-9_.~:@+-]+)+$/;
const MAX_ELEMENTS = 800;
const MAX_ELEMENT_BYTES = 200_000;
const MAX_OPS = 200;
const CLAIM_TTL = 3 * 60_000;

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

class Refusal extends Error {
  constructor(public code: string, msg: string) {
    super(msg);
  }
}

export class Agent {
  enabled = true;
  readOnly = false;
  claims = new Map<string, Claim>();
  log: LogEntry[] = [];
  lastSeen = 0;
  lastClient = "";
  edits = 0; // 人による変更の回数（エージェントが前回読んだ後に変わったかの目安）
  onActivity: () => void = () => {};

  private versions = new Map<string, number>();
  private cache = new Map<string, string>();
  private boardRef: Board | null = null;

  constructor(private host: AgentHost) {}

  // ---------------- ドキュメントの見え方 ----------------

  private docsOf(b: Board): Map<string, any> {
    const docs = new Map<string, any>();
    docs.set("board/meta", { v: 1, ...b.meta, title: b.title, order: b.order.filter((id) => b.els.has(id)) });
    const pages: Record<string, any> = {};
    for (const p of b.pages) pages[p.id] = p.gone ? { name: p.name, at: p.at, gone: true } : { name: p.name, at: p.at };
    docs.set("board/pages", { ...b.pagesExtra, pages });
    for (const [id, el] of b.els) {
      const { id: _id, ...rest } = el;
      docs.set(`elements/${id}`, rest);
    }
    for (const [k, v] of Object.entries(b.otherDocs)) docs.set(k, v);
    for (const c of this.claims.values()) docs.set(`board/claim-${c.id}`, c.data);
    return docs;
  }

  /** 現在の内容とキャッシュを比べてバージョンを進める */
  private refresh(byAgent = false): Map<string, any> {
    const b = this.host.board();
    if (b !== this.boardRef) {
      this.boardRef = b;
      this.versions.clear();
      this.cache.clear();
      this.claims.clear();
    }
    this.expireClaims();
    const docs = this.docsOf(b);
    let humanChange = false;
    for (const [path, data] of docs) {
      const s = JSON.stringify(data);
      const old = this.cache.get(path);
      if (old === s) continue;
      if (old !== undefined || this.versions.has(path)) humanChange = true;
      this.cache.set(path, s);
      this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
    }
    for (const path of [...this.cache.keys()]) {
      if (!docs.has(path)) {
        this.cache.delete(path);
        this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
        humanChange = true;
      }
    }
    if (humanChange && !byAgent) this.edits++;
    return docs;
  }

  private version(path: string, docs: Map<string, any>): number {
    return docs.has(path) ? this.versions.get(path) ?? 1 : 0;
  }

  // ---------------- claim ----------------

  private expireClaims() {
    const now = Date.now();
    let changed = false;
    for (const [id, c] of this.claims) if (now - c.at > CLAIM_TTL) {
      this.claims.delete(id);
      changed = true;
    }
    if (changed) this.host.drawClaims();
  }

  /** 表示用: 今のページにある claim の枠（ワールド座標） */
  claimBoxes(page: string): { box: Box; who: string }[] {
    this.expireClaims();
    const out: { box: Box; who: string }[] = [];
    for (const c of this.claims.values()) {
      const d = c.data;
      let box: Box | null = null;
      if (Array.isArray(d.ids)) {
        box = boxUnion(d.ids.map((id) => this.host.boxOf(id)).filter((x): x is Box => !!x));
        const first = d.ids.map((id) => this.host.board().els.get(id)).find(Boolean);
        if (first && (first.page ?? "p1") !== page) box = null;
      } else if ([d.x, d.y, d.w, d.h].every((v) => typeof v === "number")) {
        if ((d.page ?? "p1") === page) box = { x: d.x!, y: d.y!, w: d.w!, h: d.h! };
      }
      if (box) out.push({ box, who: c.who });
    }
    return out;
  }

  // ---------------- 入口 ----------------

  tools() {
    return TOOLS;
  }

  /** MCP のメソッドを処理する（Rust から中継される） */
  async handle(method: string, params: any, client: string): Promise<any> {
    this.lastSeen = Date.now();
    if (client) this.lastClient = client;
    if (method === "tools/list") return { tools: TOOLS };
    if (method !== "tools/call") throw new Refusal("method", `unknown method ${method}`);
    const name = String(params?.name ?? "");
    const args = isObj(params?.arguments) ? params.arguments : {};
    const who = client || "agent";
    try {
      if (!this.enabled) throw new Refusal("disabled", "Whiteboard Player でエージェント接続がオフになっています。ユーザーに AI パネルでオンにしてもらってください。");
      const res = await this.call(name, args, who);
      this.record(who, name, args, true);
      if (res && res.__content) return { content: res.__content };
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    } catch (e) {
      const msg = e instanceof Refusal ? `${e.code}: ${e.message}` : `error: ${(e as Error).message ?? String(e)}`;
      this.record(who, name, args, false, msg);
      return { content: [{ type: "text", text: msg }], isError: true };
    } finally {
      this.onActivity();
    }
  }

  private record(who: string, tool: string, args: any, ok: boolean, err?: string) {
    let summary = "";
    if (tool === "db_write") summary = `${(args.ops ?? []).length} 件の書き込み`;
    else if (tool === "db_get" || tool === "db_str_replace") summary = String(args.path ?? "");
    else if (tool === "db_list") summary = String(args.collection ?? "");
    else if (tool === "open_board" || tool === "save_board") summary = String(args.path ?? "");
    if (err) summary = (summary ? summary + " — " : "") + err.slice(0, 120);
    this.log.unshift({ at: Date.now(), who, tool, summary, ok });
    if (this.log.length > 50) this.log.pop();
  }

  private async call(name: string, a: any, who: string): Promise<any> {
    switch (name) {
      case "guide":
        return { __content: [{ type: "text", text: GUIDE }] };
      case "get_context":
        return this.getContext();
      case "db_get":
        return this.dbGet(String(a.path ?? ""));
      case "db_list":
        return this.dbList(a);
      case "db_write":
        return this.dbWrite(a.ops, who);
      case "db_str_replace":
        return this.dbStrReplace(a, who);
      case "get_layout":
        return this.getLayout(a);
      case "diagram_create":
        return this.diagramCreate(a, who);
      case "read_asset":
        return this.readAsset(String(a.id ?? ""));
      case "upload_asset":
        return this.uploadAsset(a);
      case "show":
        return this.show(a);
      case "save_board":
        if (this.readOnly) throw new Refusal("read_only", "読み取り専用モードです");
        return { path: await this.host.save(typeof a.path === "string" ? a.path : undefined) };
      case "open_board": {
        if (this.host.dirty() && !a.discard) throw new Refusal("dirty", "未保存の変更があります。破棄してよいとユーザーが言った場合だけ discard: true で呼んでください。");
        if (this.readOnly) throw new Refusal("read_only", "読み取り専用モードです");
        if (typeof a.path === "string" && a.path) {
          const text = await this.host.readText(a.path);
          this.host.openText(text, a.path);
        } else this.host.newBoard(typeof a.title === "string" ? a.title : undefined);
        return this.getContext();
      }
      default:
        throw new Refusal("unknown_tool", `unknown tool ${name}`);
    }
  }

  // ---------------- 読む ----------------

  private getContext() {
    const docs = this.refresh();
    const b = this.host.board();
    const sel = this.host.selection();
    const vw = this.host.viewportWorld();
    const label = (id: string) => {
      const e = b.els.get(id);
      if (!e) return id;
      const t = String(e.text ?? e.title ?? e.label ?? "").replace(/\s+/g, " ").slice(0, 40);
      return `${id} (${e.type}${t ? `: ${t}` : ""})`;
    };
    return {
      board: {
        title: b.title,
        file: this.host.path(),
        elements: b.els.size,
        pages: b.pages.filter((p) => !p.gone).map((p) => ({ id: p.id, name: p.name })),
        metaVersion: this.version("board/meta", docs),
      },
      context: {
        claim: Math.random().toString(36).slice(2, 10).padEnd(8, "0").slice(0, 8),
        page: this.host.page(),
        viewport: { x: Math.round(vw.x), y: Math.round(vw.y), w: Math.round(vw.w), h: Math.round(vw.h) },
        selected: sel.slice(-20),
        ...(sel.length > 20 ? { selectedCount: sel.length } : {}),
        selection: sel.slice(-5).map(label),
        editing: this.host.editingId(),
        edits: this.edits,
        dirty: this.host.dirty(),
      },
      readOnly: this.readOnly,
    };
  }

  private dbGet(path: string) {
    const docs = this.refresh();
    if (!docs.has(path)) return { path, exists: false, version: 0 };
    return { path, exists: true, version: this.version(path, docs), data: docs.get(path) };
  }

  private dbList(a: any) {
    const docs = this.refresh();
    const coll = String(a.collection ?? "elements").replace(/\/$/, "");
    const limit = Math.min(1000, Math.max(1, Number(a.limit ?? 100) || 100));
    const offset = Math.max(0, Number(a.cursor ?? 0) || 0);
    const where: any[] = Array.isArray(a.where) ? a.where : [];
    let rows = [...docs.entries()]
      .filter(([p]) => p.startsWith(coll + "/") && !p.slice(coll.length + 1).includes("/"))
      .map(([path, data]) => ({ path, id: path.slice(coll.length + 1), version: this.version(path, docs), data }));
    // ボードの重なり順（奥 → 手前）で並べる
    if (coll === "elements") {
      const order = new Map(this.host.board().order.map((id, i) => [id, i]));
      rows.sort((x, y) => (order.get(x.id) ?? 1e9) - (order.get(y.id) ?? 1e9));
    }
    for (const w of where) rows = rows.filter((r) => matchWhere(r.data, w, coll));
    if (isObj(a.orderBy) && typeof a.orderBy.field === "string") {
      const f = a.orderBy.field, dir = a.orderBy.direction === "desc" ? -1 : 1;
      rows.sort((x, y) => (cmp(getField(x.data, f, coll), getField(y.data, f, coll)) ?? 0) * dir);
    }
    const page = rows.slice(offset, offset + limit);
    return { collection: coll, total: rows.length, docs: page, ...(offset + limit < rows.length ? { next_cursor: String(offset + limit) } : {}) };
  }

  private getLayout(a: any) {
    this.refresh();
    const b = this.host.board();
    const page = typeof a.page === "string" ? a.page : this.host.page();
    if (page !== this.host.page()) this.host.setPage(page);
    const want = Array.isArray(a.ids) ? new Set(a.ids.map(String)) : null;
    const ids = this.host.visibleIds().filter((id) => !want || want.has(id));
    const boxes: Record<string, any> = {};
    for (const id of ids) {
      const el = b.els.get(id)!;
      if (el.type === "arrow") {
        const pts = this.host.arrowPts(id);
        if (pts) boxes[id] = { type: "arrow", route: pts.map((p) => [Math.round(p[0]), Math.round(p[1])]) };
        continue;
      }
      const bx = this.host.boxOf(id);
      if (bx) boxes[id] = { type: el.type, x: Math.round(bx.x), y: Math.round(bx.y), w: Math.round(bx.w), h: Math.round(bx.h) };
    }
    return { page, boxes, issues: this.issues(page) };
  }

  /** 見た目の問題（文字のはみ出し、重なり、矢印の切れ）を最大 20 件 */
  private issues(_page: string) {
    const b = this.host.board();
    const out: any[] = [];
    const ids = this.host.visibleIds();
    for (const id of ids) {
      const el = b.els.get(id)!;
      const dom = this.host.domOf(id);
      if (el.type === "shape" && dom) {
        const t = dom.querySelector<HTMLElement>(".shape-text");
        const inner = t?.firstElementChild as HTMLElement | null;
        if (t && inner && (inner.scrollHeight > t.clientHeight + 2 || inner.scrollWidth > t.clientWidth + 2)) out.push({ kind: "text_cut_off", id, hint: "ブロックを大きくするか文字を減らす" });
      }
      if (el.type === "arrow") {
        for (const end of ["from", "to"]) {
          const r = el[end];
          if (typeof r === "string" && !b.els.has(r)) out.push({ kind: "arrow_dangling", id, hint: `${end} の ${r} がありません` });
          else if (typeof r === "string" && !this.host.boxOf(r)) out.push({ kind: "arrow_other_page", id, hint: `${end} の ${r} は別ページです` });
        }
      }
    }
    const solid = ids.filter((id) => ["shape", "text", "image", "html", "table", "link", "note"].includes(b.els.get(id)!.type));
    const bx = new Map(solid.map((id) => [id, this.host.boxOf(id)] as const));
    for (let i = 0; i < solid.length && out.length < 20; i++) {
      for (let j = i + 1; j < solid.length && out.length < 20; j++) {
        const A = bx.get(solid[i]), B = bx.get(solid[j]);
        if (!A || !B || !intersects(shrink(A, 4), shrink(B, 4))) continue;
        if (contains(A, B) || contains(B, A)) continue;
        const ga = b.els.get(solid[i])!.groups ?? [], gb = b.els.get(solid[j])!.groups ?? [];
        if (ga.some((g) => gb.includes(g))) continue;
        out.push({ kind: "overlap", ids: [solid[i], solid[j]] });
      }
    }
    return out.slice(0, 20);
  }

  private readAsset(id: string) {
    const b = this.host.board();
    const key = id.replace(/^_blob\//, "");
    const url = b.assets[key] ?? b.assets[`_blob/${key}`] ?? (id.startsWith("data:") ? id : undefined);
    if (!url) throw new Refusal("not_found", `asset ${id} はファイルに含まれていません`);
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new Refusal("invalid", "data URI ではありません");
    if (m[1].startsWith("image/") && m[2] && m[1] !== "image/svg+xml") return { __content: [{ type: "image", data: m[3], mimeType: m[1] }] };
    const text = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
    return { __content: [{ type: "text", text: text.slice(0, 200_000) }] };
  }

  // ---------------- 書く ----------------

  private uploadAsset(a: any) {
    if (this.readOnly) throw new Refusal("read_only", "読み取り専用モードです");
    const mime = String(a.mimeType ?? "");
    const data = String(a.data ?? "");
    if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(mime)) throw new Refusal("invalid", "mimeType は image/png, image/jpeg, image/webp, image/gif, image/svg+xml のどれか");
    if (!data || data.length > 12_000_000) throw new Refusal("too_large", "data（base64）が空か大きすぎます（約 9MB まで）");
    const key = "local-" + Math.random().toString(36).slice(2, 10);
    this.host.board().assets[key] = `data:${mime};base64,${data}`;
    return { url: `_blob/${key}`, id: key };
  }

  private show(a: any) {
    const b = this.host.board();
    let box: Box | null = null;
    let ids: string[] | undefined;
    if (Array.isArray(a.ids) && a.ids.length) {
      ids = a.ids.map(String).filter((id: string) => b.els.has(id));
      const first = b.els.get(ids![0]);
      if (first) this.host.setPage(first.page ?? "p1");
      box = boxUnion(ids!.map((id) => this.host.boxOf(id)).filter((x): x is Box => !!x));
    } else if ([a.x, a.y, a.w, a.h].every((v) => typeof v === "number")) {
      if (typeof a.page === "string") this.host.setPage(a.page);
      box = { x: a.x, y: a.y, w: a.w, h: a.h };
    }
    if (!box) throw new Refusal("invalid", "ids か x,y,w,h を渡してください");
    this.host.focus(box, a.select ? ids : undefined);
    return { ok: true };
  }

  private dbStrReplace(a: any, who: string) {
    const path = String(a.path ?? "");
    const field = String(a.field ?? "");
    const docs = this.refresh();
    if (!docs.has(path)) throw new Refusal("not_found", `${path} がありません`);
    const cur = docs.get(path);
    const val = cur?.[field];
    if (typeof val !== "string") throw new Refusal("invalid", `${path} の ${field} は文字列ではありません`);
    const old = String(a.old_str ?? "");
    if (!old) throw new Refusal("invalid", "old_str が空です");
    const count = val.split(old).length - 1;
    if (count === 0) throw new Refusal("no_match", "old_str が見つかりません");
    if (count > 1 && !a.replace_all) throw new Refusal("ambiguous", `old_str が ${count} 箇所にあります。もっと長くするか replace_all: true`);
    const next = a.replace_all ? val.split(old).join(String(a.new_str ?? "")) : val.replace(old, () => String(a.new_str ?? ""));
    const op: any = { op: "update", path, data: { [field]: next } };
    if (a.ifVersion !== undefined) op.ifVersion = a.ifVersion;
    else op.ifVersion = this.version(path, docs); // str_replace は ifVersion 省略可
    return this.dbWrite([op], who);
  }

  private dbWrite(ops: unknown, who: string) {
    if (this.readOnly) throw new Refusal("read_only", "読み取り専用モードです。ユーザーに AI パネルで書き込みを許可してもらってください。");
    if (!Array.isArray(ops) || ops.length === 0) throw new Refusal("invalid", "ops は 1 件以上の配列");
    if (ops.length > MAX_OPS) throw new Refusal("too_many", `1 回の ops は ${MAX_OPS} 件まで`);
    if (JSON.stringify(ops).length > 4_000_000) throw new Refusal("too_large", "1 回の書き込みが大きすぎます");

    const docs = this.refresh();
    const b = this.host.board();
    const before = fullClone(b);
    const claimsBefore = new Map(this.claims);
    const touched = new Set<string>();
    let boardChanged = false;
    this.host.begin();
    try {
      ops.forEach((raw, i) => {
        if (!isObj(raw)) throw new Refusal("invalid", `ops[${i}] がオブジェクトではありません`);
        const op = String(raw.op ?? "");
        const path = String(raw.path ?? "");
        if (!["set", "update", "delete"].includes(op)) throw new Refusal("invalid", `ops[${i}].op は set / update / delete`);
        if (!PATH_RE.test(path)) throw new Refusal("invalid", `ops[${i}].path が不正です: ${path}`);
        const exists = docs.has(path);
        const ver = this.version(path, docs);
        if (exists) {
          if (raw.ifVersion === undefined) throw new Refusal("version_required", `ops[${i}] ${path} は既にあるので ifVersion が必要です（現在 ${ver}）`);
          if (Number(raw.ifVersion) !== ver) throw new Refusal("conflict", `ops[${i}] ${path} は変更されています（ifVersion ${raw.ifVersion}、現在 ${ver}）。読み直してください`);
        } else if (op === "update" || op === "delete") {
          throw new Refusal("not_found", `ops[${i}] ${path} がありません（set を使ってください）`);
        } else if (raw.ifVersion !== undefined && Number(raw.ifVersion) !== 0) {
          throw new Refusal("conflict", `ops[${i}] ${path} は存在しません（ifVersion は 0 か省略）`);
        }
        if (op !== "delete" && !isObj(raw.data)) throw new Refusal("invalid", `ops[${i}].data はオブジェクト`);
        const data = op === "delete" ? null : clone(raw.data);

        if (path.startsWith("board/claim-")) {
          const id = path.slice("board/claim-".length);
          if (!/^[a-z0-9]{1,16}$/.test(id)) throw new Refusal("invalid", "claim の id は英小文字と数字 1〜16 文字");
          // {} を書くと claim は終わる
          if (op === "delete" || !data || Object.keys(data).length === 0) {
            this.claims.delete(id);
            docs.delete(path);
          } else {
            const prev = this.claims.get(id);
            const next = op === "update" && prev ? merge(clone(prev.data), data) : data;
            this.claims.set(id, { id, data: next, who, at: Date.now() });
            docs.set(path, next);
          }
          return;
        }

        boardChanged = true;
        if (path === "board/meta") {
          if (op === "delete") throw new Refusal("invalid", "board/meta は消せません");
          const cur = op === "set" ? {} : docs.get(path);
          const next = op === "set" ? data : merge(clone(cur), data);
          applyMeta(b, next);
          docs.set(path, next);
          return;
        }
        if (path === "board/pages") {
          if (op === "delete") throw new Refusal("invalid", "board/pages は消せません");
          const next = op === "set" ? data : merge(clone(docs.get(path)), data);
          applyPages(b, next);
          docs.set(path, next);
          return;
        }
        if (path.startsWith("elements/")) {
          const id = path.slice("elements/".length);
          if (!ID_RE.test(id) || /^\.+$/.test(id)) throw new Refusal("invalid", `要素の id が不正です: ${id}`);
          if (op === "delete") {
            if (b.els.get(id)?.locked) throw new Refusal("locked", `${id} はロックされています`);
            b.els.delete(id);
            b.order = b.order.filter((x) => x !== id);
            docs.delete(path);
            touched.add(id);
            return;
          }
          const cur = b.els.get(id);
          if (cur?.locked && !(op === "update" && Object.keys(data).length === 1 && data.locked === null)) throw new Refusal("locked", `${id} はロックされています`);
          let next: any;
          if (op === "set") next = data;
          else {
            const { id: _x, ...rest } = cur!;
            next = merge(clone(rest), data);
          }
          if (typeof next.type !== "string") throw new Refusal("invalid", `${id} に type がありません`);
          if (JSON.stringify(next).length > MAX_ELEMENT_BYTES) throw new Refusal("too_large", `${id} が 200KB を超えます`);
          if (!cur && b.els.size >= MAX_ELEMENTS) throw new Refusal("too_many", `要素は ${MAX_ELEMENTS} 個まで`);
          delete next.id;
          const el = { ...next, id } as El;
          b.els.set(id, el);
          if (!b.order.includes(id)) this.host.insertOrder(el);
          docs.set(path, next);
          touched.add(id);
          return;
        }
        // comments/ など、その他のドキュメント
        if (op === "delete") delete b.otherDocs[path];
        else b.otherDocs[path] = op === "set" ? data : merge(clone(b.otherDocs[path] ?? {}), data);
        docs.set(path, b.otherDocs[path]);
      });
    } catch (e) {
      restoreFull(b, before);
      this.claims = claimsBefore;
      this.host.abort();
      throw e;
    }

    if (!boardChanged) this.host.abort(); // claim だけなら履歴に積まない
    else this.host.relayout?.(); // 図のノードを足した・変えたなら、配置もエージェントの変更に含める
    const after = this.refresh(true);
    const results = (ops as any[]).map((o) => ({ path: o.path, version: this.version(String(o.path), after), exists: after.has(String(o.path)) }));
    if (boardChanged) this.host.changed([...touched], who, (ops as any[]).filter((o) => !String(o.path).startsWith("board/claim-")).length);
    this.host.drawClaims();
    return { ok: true, results };
  }

  /** アウトラインから自動レイアウト図（マインドマップ）を作る。座標の計算はアプリが行う */
  private diagramCreate(a: any, who: string) {
    if (this.readOnly) throw new Refusal("read_only", "読み取り専用モードです。ユーザーに AI パネルで書き込みを許可してもらってください。");
    if (!this.host.diagramFromOutline) throw new Refusal("unsupported", "このアプリでは使えません");
    this.refresh();
    const outline = String(a.outline ?? "");
    const at: Pt | undefined = typeof a.x === "number" && typeof a.y === "number" ? [a.x, a.y] : undefined;
    const page = typeof a.page === "string" ? a.page : this.host.page();
    const b = this.host.board();
    if (!b.pages.some((p) => p.id === page && !p.gone)) throw new Refusal("bad_page", `page ${page} はありません`);
    const els = this.host.diagramFromOutline(String(a.kind ?? "mindmap"), outline, at);
    this.host.begin();
    for (const el of els) {
      if (page !== "p1") el.page = page;
      b.els.set(el.id, el);
      this.host.insertOrder(el);
    }
    this.host.relayout?.();
    const after = this.refresh(true);
    const ids = els.map((e) => e.id);
    for (const e of b.els.values()) if (e.dg?.gen && e.dg.d === ids[0]) ids.push(e.id);
    this.host.changed(ids, who, 1);
    return { ok: true, root: els[0].id, ids, versions: Object.fromEntries(ids.map((id) => [`elements/${id}`, this.version(`elements/${id}`, after)])) };
  }
}

// ---------------- 補助 ----------------

const TOOLS = [
  {
    name: "guide",
    description: "最初に呼ぶ。このホワイトボードの要素の形式、書き込みの決まり（claim、ifVersion、id、重なり順）、レイアウトの考え方を返す。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_context",
    description: "開いているボードとユーザーの今の状態: タイトル、ページ、表示範囲（viewport、ワールド座標）、選択中の要素、編集中の要素、edits（人の変更回数）、claim に使う id。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "db_get",
    description: "ドキュメントを 1 つ読む。path 例: board/meta, board/pages, elements/e12。version は書き込みの ifVersion に使う。",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "db_list",
    description: "コレクションのドキュメントを読む。elements は重なり順（奥→手前）。where で絞り込める（page は省略時 p1 として比べる）。",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "elements / comments など", default: "elements" },
        limit: { type: "number", default: 100, maximum: 1000 },
        cursor: { type: "string" },
        where: {
          type: "array",
          items: { type: "object", properties: { field: { type: "string" }, op: { type: "string", enum: ["==", "!=", "<", "<=", ">", ">=", "in", "array-contains"] }, value: {} }, required: ["field", "op", "value"] },
        },
        orderBy: { type: "object", properties: { field: { type: "string" }, direction: { type: "string", enum: ["asc", "desc"] } } },
      },
    },
  },
  {
    name: "db_write",
    description: "まとめて書き込む（全部成功するか、何もしないか）。op: set（作成・置き換え）/ update（深いマージ。値 null でフィールド削除）/ delete。既存ドキュメントには ifVersion（最後に読んだ version）が必須。ユーザーの Undo 1 回で戻せる。",
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          maxItems: MAX_OPS,
          items: {
            type: "object",
            properties: { op: { type: "string", enum: ["set", "update", "delete"] }, path: { type: "string" }, data: { type: "object" }, ifVersion: { type: "number" } },
            required: ["op", "path"],
          },
        },
      },
      required: ["ops"],
    },
  },
  {
    name: "db_str_replace",
    description: "ドキュメントの文字列フィールドの一部を置き換える（長い html / sketch / SVG の src の一部だけ直すとき）。",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, field: { type: "string" }, old_str: { type: "string" }, new_str: { type: "string" }, replace_all: { type: "boolean" }, ifVersion: { type: "number" } },
      required: ["path", "field", "old_str", "new_str"],
    },
  },
  {
    name: "diagram_create",
    description: "自動レイアウト図を作る。outline は字下げした箇条書き（Markdown。1 行目が中心）。座標はアプリが計算し、ノードの追加・変更のたびに配置し直す。x, y はルートの中心（省略時は画面の中央）。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["mindmap"], default: "mindmap" },
        outline: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        page: { type: "string" },
      },
      required: ["outline"],
    },
  },
  {
    name: "get_layout",
    description: "描画後の実寸（テキストの幅・高さ、表の大きさ、矢印の経路）と、見た目の問題（文字のはみ出し・重なり・切れた矢印）を返す。",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } }, page: { type: "string" } } },
  },
  {
    name: "read_asset",
    description: "_blob/<id> の画像を読む（画像として返る）。",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "upload_asset",
    description: "画像を追加し、image 要素の src に使う url（_blob/<id>）を返す。100KB 以下なら data URI を直接 src に書いてもよい。",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, mimeType: { type: "string" }, data: { type: "string", description: "base64" } },
      required: ["mimeType", "data"],
    },
  },
  {
    name: "show",
    description: "ユーザーの画面をその要素（または範囲）に移す。select: true で選択もする。",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" }, page: { type: "string" }, select: { type: "boolean" } },
    },
  },
  {
    name: "save_board",
    description: "ボードをファイルに保存する。path を省くと今のファイルに上書き。ユーザーに頼まれたときだけ使う。",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "open_board",
    description: "ファイルを開く（path）か、path なしで新しいボードを作る。未保存の変更があると拒否される（discard: true はユーザーが破棄を認めたときだけ）。",
    inputSchema: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, discard: { type: "boolean" } } },
  },
];

function merge(t: any, patch: any): any {
  if (!isObj(t)) t = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete t[k];
    else if (isObj(v) && isObj(t[k])) merge(t[k], v);
    else t[k] = clone(v);
  }
  return t;
}

function applyMeta(b: Board, m: any) {
  const { v: _v, title, order, ...rest } = m ?? {};
  if (typeof title === "string") b.title = title;
  if (Array.isArray(order)) {
    const seen = new Set<string>();
    const next: string[] = [];
    for (const id of order) if (typeof id === "string" && b.els.has(id) && !seen.has(id)) { seen.add(id); next.push(id); }
    for (const id of b.order) if (b.els.has(id) && !seen.has(id)) next.push(id);
    b.order = next;
  }
  b.meta = rest;
}

function applyPages(b: Board, d: any) {
  const { pages, ...extra } = d ?? {};
  if (!isObj(pages)) throw new Refusal("invalid", "board/pages には pages（{<id>: {name, at}}）が必要");
  const list = Object.entries(pages)
    .filter(([, p]) => isObj(p))
    .map(([id, p]: [string, any]) => ({ id, name: String(p.name ?? id), at: Number(p.at ?? 0), ...(p.gone ? { gone: true } : {}) }));
  if (!list.some((p) => !p.gone)) throw new Refusal("invalid", "ページが 1 つは必要です");
  list.sort((x, y) => x.at - y.at);
  b.pages = list;
  b.pagesExtra = extra;
}

function fullClone(b: Board) {
  return {
    title: b.title,
    order: [...b.order],
    els: new Map([...b.els].map(([k, v]) => [k, clone(v)])),
    pages: clone(b.pages),
    meta: clone(b.meta),
    pagesExtra: clone(b.pagesExtra),
    otherDocs: clone(b.otherDocs),
  };
}

function restoreFull(b: Board, s: ReturnType<typeof fullClone>) {
  Object.assign(b, s);
}

function getField(d: any, f: string, coll: string) {
  if (coll === "elements" && f === "page") return d?.page ?? "p1";
  return f.split(".").reduce((o, k) => (o == null ? undefined : o[k]), d);
}

function cmp(a: any, b: any): number | null {
  if (a === undefined || b === undefined) return null;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function matchWhere(d: any, w: any, coll: string): boolean {
  if (!isObj(w)) return true;
  const v = getField(d, String(w.field), coll);
  const x = w.value;
  switch (w.op) {
    case "==": return JSON.stringify(v) === JSON.stringify(x);
    case "!=": return JSON.stringify(v) !== JSON.stringify(x);
    case "<": { const c = cmp(v, x); return c !== null && c < 0; }
    case "<=": { const c = cmp(v, x); return c !== null && c <= 0; }
    case ">": { const c = cmp(v, x); return c !== null && c > 0; }
    case ">=": { const c = cmp(v, x); return c !== null && c >= 0; }
    case "in": return Array.isArray(x) && x.some((y) => JSON.stringify(y) === JSON.stringify(v));
    case "array-contains": return Array.isArray(v) && v.some((y) => JSON.stringify(y) === JSON.stringify(x));
    default: return true;
  }
}

function shrink(b: Box, n: number): Box {
  return { x: b.x + n, y: b.y + n, w: Math.max(0, b.w - n * 2), h: Math.max(0, b.h - n * 2) };
}
