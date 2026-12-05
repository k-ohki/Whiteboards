// アーティファクト版の AI パネルのチャット。
//
// アーティファクトの sample（ページから Claude に聞く機能）に、エージェント API のツールを
// そのまま渡す。Claude がツールを呼ぶと、ページの中で Agent.handle が動く（MCP と同じ処理）。
// 書き込みはボードに入り、アーティファクトのデータベースへ同期される。

import type { Agent } from "./agent";
import { GUIDE } from "./agent-guide";

/** ページの中の Claude に渡すツール（ファイル操作と画像は除く） */
const PAGE_TOOLS = ["get_context", "db_get", "db_list", "db_write", "db_str_replace", "get_layout", "diagram_create", "show"];
const MAX_RESULT = 30_000; // sample のツール結果は 32KB まで
const MAX_TURNS = 12;
const WHO = "Claude（AI パネル）";

const RULES = `あなたは Whiteboard Player（Claude Whiteboard 互換のホワイトボード）の中で、ユーザーと一緒にボードを編集するアシスタントです。
ボードはツール（get_context, db_get, db_list, db_write, db_str_replace, get_layout, diagram_create, show）で読み書きします。
- ツールを呼べる回数は少ない。最後のメッセージに「今の状態」（context と要素の一覧、各 version）があるので、まずそれを使い、読み直しは必要なときだけにする。
- 書き込みはできるだけ 1 回の db_write にまとめる。claim は省いてよい。
- conflict になったら、そのドキュメントを読み直して 1 回だけやり直す。
- 返事は日本語で 2〜3 文。何をどこに置いたか、何を仮定したかを書く。ボードを変えない質問には、ツールを使わずに答えてよい。

以下はボードの形式のガイドです。

`;

export type ChatMsg = { role: "user" | "assistant" | "tool" | "err"; text: string };

export class PageChat {
  msgs: ChatMsg[] = [];
  running: AbortController | null = null;
  private turns: { role: "user" | "assistant"; content: string }[] = [];

  constructor(private agent: Agent, private sample: any, private onChange: () => void) {}

  private async tool(name: string, args: any): Promise<string> {
    const res = await this.agent.handle("tools/call", { name, arguments: args ?? {} }, WHO);
    const text = (res?.content ?? []).map((c: any) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
    if (res?.isError) throw new Error(text);
    return text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + "\n…（長いので切りました。db_list の limit / cursor か db_get で読んでください）" : text;
  }

  /** 今のボードの様子（最後のメッセージに付ける） */
  private async state(): Promise<string> {
    const ctx = await this.tool("get_context", {});
    let els = await this.tool("db_list", { collection: "elements", limit: 300 });
    if (els.length > 60_000) els = els.slice(0, 60_000) + "…（続きは db_list の cursor で）";
    return `[今の状態]\nget_context: ${ctx}\n\ndb_list elements: ${els}`;
  }

  async send(text: string) {
    if (this.running || !text.trim()) return;
    const ctl = new AbortController();
    this.running = ctl;
    this.msgs.push({ role: "user", text });
    const answer: ChatMsg = { role: "assistant", text: "考えています…" };
    this.msgs.push(answer);
    this.onChange();
    try {
      const tools = (await this.sample.limits().catch(() => null))?.tools ? this.agent.tools()
        .filter((t) => PAGE_TOOLS.includes(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          execute: async (input: any) => {
            this.msgs.splice(this.msgs.indexOf(answer), 0, { role: "tool", text: `${t.name} ${summarize(t.name, input)}` });
            this.onChange();
            return this.tool(t.name, input);
          },
        })) : undefined;
      if (!tools) this.msgs.splice(this.msgs.indexOf(answer), 0, { role: "err", text: "この表示ではツールを使えないため、ボードは変更できません（質問には答えられます）" });
      const input = [
        { role: "user" as const, content: RULES + GUIDE },
        ...this.turns.slice(-MAX_TURNS),
        { role: "user" as const, content: `${text}\n\n${await this.state()}` },
      ];
      const { text: out, truncated } = await this.sample(input, {
        signal: ctl.signal,
        cache: false,
        ...(tools ? { tools } : {}),
        onText: ({ text: t }: { text: string }) => {
          answer.text = t;
          this.onChange();
        },
      });
      answer.text = out + (truncated ? "\n（途中で切れました）" : "");
      this.turns.push({ role: "user", content: text }, { role: "assistant", content: out });
    } catch (e: any) {
      const code = e?.code ?? "";
      answer.text = e?.text ?? "";
      if (!answer.text) this.msgs.splice(this.msgs.indexOf(answer), 1);
      if (code !== "cancelled") this.msgs.push({ role: "err", text: errText(code, e?.message) });
      if (code === "not_granted" || code === "sampling_disabled") this.disabled = true;
    } finally {
      this.running = null;
      this.onChange();
    }
  }

  stop() {
    this.running?.abort();
  }

  clear() {
    if (this.running) return;
    this.msgs = [];
    this.turns = [];
    this.onChange();
  }

  disabled = false;
}

function summarize(name: string, a: any): string {
  if (name === "db_write") return `${(a?.ops ?? []).length} 件`;
  if (name === "db_get" || name === "db_str_replace") return String(a?.path ?? "");
  if (name === "diagram_create") return String(a?.outline ?? "").split("\n")[0].slice(0, 30);
  return "";
}

function errText(code: string, msg?: string): string {
  switch (code) {
    case "not_granted": return "Claude の利用が許可されませんでした。";
    case "sampling_disabled": return "このアカウントでは、ページから Claude を使えません。";
    case "rate_limited": return "混み合っているか、利用の上限です。少し待ってからもう一度送ってください。";
    case "session_expired": return "サインインし直してください。";
    case "prompt_too_large": return "ボードが大きすぎて送れません。選択して範囲を絞るか、チャットの Claude に頼んでください。";
    case "refused": return "この依頼には答えられませんでした。";
    case "tools_unavailable": return "この表示ではツールを使えません。";
    default: return `うまくいきませんでした（${code || msg || "不明"}）。もう一度送ってください。`;
  }
}
