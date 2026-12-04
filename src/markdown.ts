// Whiteboard の text で使えるインライン記法だけを HTML にする
// **bold** *italic* ***both*** `code` [label](https://…)、行頭 "- " "1. " はリスト

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function inline(s: string): string {
  let out = "";
  let i = 0;
  const re = /(`[^`]+`)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(\*\*\*[^*]+\*\*\*)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out += esc(s.slice(i, m.index));
    const t = m[0];
    if (m[1]) out += `<code>${esc(t.slice(1, -1))}</code>`;
    else if (m[2]) {
      const label = t.slice(1, t.indexOf("]("));
      out += `<a href="${esc(m[3])}" data-href="${esc(m[3])}">${esc(label)}</a>`;
    } else if (m[4]) out += `<b><i>${esc(t.slice(3, -3))}</i></b>`;
    else if (m[5]) out += `<b>${esc(t.slice(2, -2))}</b>`;
    else if (m[6]) out += `<i>${esc(t.slice(1, -1))}</i>`;
    i = m.index + t.length;
  }
  out += esc(s.slice(i));
  return out;
}

export function renderRich(text: string): string {
  const lines = String(text ?? "").split("\n");
  const parts: string[] = [];
  for (const line of lines) {
    const ul = /^(\s*)- (.*)$/.exec(line);
    const ol = /^(\s*)(\d+)\. (.*)$/.exec(line);
    if (ul) parts.push(`<div class="li"><span class="bullet">•</span><span>${inline(ul[2])}</span></div>`);
    else if (ol) parts.push(`<div class="li"><span class="bullet">${ol[2]}.</span><span>${inline(ol[3])}</span></div>`);
    else parts.push(`<div class="ln">${line === "" ? "<br>" : inline(line)}</div>`);
  }
  return parts.join("");
}

/** <title> を html から取り出す */
export function htmlTitle(html: string): string {
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html ?? "");
  return m ? m[1].trim() : "";
}
