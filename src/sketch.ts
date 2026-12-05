// 画面スケッチ（image.sketch の HTML）を手描き風に描くための srcdoc を作る。
// Tailwind のよく使うクラスだけを、その場で CSS に変換する（ネットワーク不要）。

const SPACING = (v: string): string | null => {
  if (v === "px") return "1px";
  if (v === "0") return "0px";
  if (v === "auto") return "auto";
  if (v === "full") return "100%";
  if (v === "screen") return "100vh";
  const f = /^(\d+)\/(\d+)$/.exec(v);
  if (f) return `${(Number(f[1]) / Number(f[2])) * 100}%`;
  const n = Number(v);
  if (Number.isFinite(n)) return `${n * 4}px`;
  const arb = /^\[(.+)\]$/.exec(v);
  if (arb) return arb[1].replace(/_/g, " ");
  return null;
};

const TEXT_SZ: Record<string, [number, number]> = {
  xs: [12, 16], sm: [14, 20], base: [16, 24], lg: [18, 28], xl: [20, 28], "2xl": [24, 32], "3xl": [30, 36],
  "4xl": [36, 40], "5xl": [48, 52], "6xl": [60, 64], "7xl": [72, 76], "8xl": [96, 100], "9xl": [128, 132],
};

const MAXW: Record<string, string> = {
  xs: "320px", sm: "384px", md: "448px", lg: "512px", xl: "576px", "2xl": "672px", "3xl": "768px", "4xl": "896px",
  "5xl": "1024px", "6xl": "1152px", "7xl": "1280px", full: "100%", none: "none",
};

// Tailwind の色名 → ボードの色
const FAMILY: Record<string, string> = {
  red: "pink", rose: "pink", pink: "pink", fuchsia: "pink",
  orange: "peach", amber: "peach",
  yellow: "yellow", lime: "yellow",
  green: "green", emerald: "green", teal: "green",
  cyan: "blue", sky: "blue", blue: "blue", indigo: "blue",
  violet: "purple", purple: "purple",
  gray: "grey", slate: "grey", zinc: "grey", neutral: "grey", stone: "grey",
};
const BG: Record<string, string> = {
  pink: "#F6B9CF", peach: "#FFCB9E", yellow: "#FADB6E", green: "#A9DFB4", blue: "#A8CCF3", purple: "#CDBDF2", grey: "#E2E1DC",
};
const FG: Record<string, string> = {
  pink: "#C0396B", peach: "#C4623F", yellow: "#A27B00", green: "#2D8A4E", blue: "#2F6BD8", purple: "#7A52D1", grey: "#6B6A63",
};

function cssEsc(cls: string): string {
  return cls.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

function rule(cls: string): string | null {
  // 変種（hover: md: など）は外して基本だけ適用
  const base = cls.includes(":") ? cls.slice(cls.lastIndexOf(":") + 1) : cls;
  const neg = base.startsWith("-");
  const c = neg ? base.slice(1) : base;
  const d = decl(c, neg);
  if (!d) return null;
  return `.${cssEsc(cls)}{${d}}`;
}

function decl(c: string, neg: boolean): string | null {
  const simple: Record<string, string> = {
    flex: "display:flex", "inline-flex": "display:inline-flex", grid: "display:grid", block: "display:block",
    "inline-block": "display:inline-block", inline: "display:inline", hidden: "display:none",
    "flex-col": "flex-direction:column", "flex-row": "flex-direction:row", "flex-wrap": "flex-wrap:wrap",
    "flex-1": "flex:1 1 0%", "flex-auto": "flex:1 1 auto", "flex-none": "flex:none", grow: "flex-grow:1", "shrink-0": "flex-shrink:0",
    "items-start": "align-items:flex-start", "items-center": "align-items:center", "items-end": "align-items:flex-end",
    "items-stretch": "align-items:stretch", "items-baseline": "align-items:baseline",
    "justify-start": "justify-content:flex-start", "justify-center": "justify-content:center", "justify-end": "justify-content:flex-end",
    "justify-between": "justify-content:space-between", "justify-around": "justify-content:space-around", "justify-evenly": "justify-content:space-evenly",
    "self-start": "align-self:flex-start", "self-center": "align-self:center", "self-end": "align-self:flex-end", "self-stretch": "align-self:stretch",
    "place-items-center": "place-items:center", "content-center": "align-content:center",
    "text-left": "text-align:left", "text-center": "text-align:center", "text-right": "text-align:right",
    "font-bold": "font-weight:700", "font-semibold": "font-weight:600", "font-medium": "font-weight:500", "font-normal": "font-weight:400",
    italic: "font-style:italic", underline: "text-decoration:underline", uppercase: "text-transform:uppercase",
    truncate: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap", "whitespace-nowrap": "white-space:nowrap",
    border: "border:2px solid var(--pen)", "border-0": "border:0", "border-2": "border:2.5px solid var(--pen)", "border-4": "border:3.5px solid var(--pen)",
    "border-t": "border-top:2px solid var(--pen)", "border-b": "border-bottom:2px solid var(--pen)",
    "border-l": "border-left:2px solid var(--pen)", "border-r": "border-right:2px solid var(--pen)",
    "border-dashed": "border-style:dashed", "border-dotted": "border-style:dotted",
    rounded: "border-radius:6px", "rounded-sm": "border-radius:3px", "rounded-md": "border-radius:8px", "rounded-lg": "border-radius:10px",
    "rounded-xl": "border-radius:14px", "rounded-2xl": "border-radius:18px", "rounded-3xl": "border-radius:24px", "rounded-full": "border-radius:9999px",
    "rounded-none": "border-radius:0",
    relative: "position:relative", absolute: "position:absolute", fixed: "position:absolute", sticky: "position:relative",
    "inset-0": "inset:0", "overflow-hidden": "overflow:hidden", "overflow-auto": "overflow:hidden", "overflow-x-auto": "overflow:hidden",
    "aspect-video": "aspect-ratio:16/9", "aspect-square": "aspect-ratio:1/1",
    "mx-auto": "margin-left:auto;margin-right:auto", "ml-auto": "margin-left:auto", "mr-auto": "margin-right:auto", "mt-auto": "margin-top:auto",
    "w-full": "width:100%", "h-full": "height:100%", "w-screen": "width:100%", "h-screen": "height:100%", "w-fit": "width:fit-content",
    "min-h-screen": "min-height:100%", "min-w-0": "min-width:0", "w-auto": "width:auto",
    "bg-white": "background:#fff", "bg-black": "background:var(--pen);color:#fff", "bg-transparent": "background:transparent",
    "text-white": "color:#fff", "text-black": "color:var(--pen)",
    "list-disc": "list-style:disc;padding-left:1.2em", "list-decimal": "list-style:decimal;padding-left:1.4em", "list-none": "list-style:none",
    shadow: "", "shadow-sm": "", "shadow-md": "", "shadow-lg": "", "shadow-xl": "",
  };
  if (c in simple) return simple[c] || null;

  let m: RegExpExecArray | null;
  if ((m = /^text-(xs|sm|base|lg|xl|[2-9]xl)$/.exec(c))) return `font-size:${TEXT_SZ[m[1]][0]}px;line-height:${TEXT_SZ[m[1]][1]}px`;
  if ((m = /^(bg|text|border)-([a-z]+)-(\d{2,3})$/.exec(c)) && FAMILY[m[2]]) {
    const fam = FAMILY[m[2]];
    if (m[1] === "bg") return `background:${BG[fam]}`;
    if (m[1] === "text") return `color:${FG[fam]}`;
    return `border-color:${FG[fam]}`;
  }
  if ((m = /^max-w-(.+)$/.exec(c)) && MAXW[m[1]]) return `max-width:${MAXW[m[1]]}`;
  if ((m = /^grid-cols-(\d+)$/.exec(c))) return `grid-template-columns:repeat(${m[1]},minmax(0,1fr))`;
  if ((m = /^grid-rows-(\d+)$/.exec(c))) return `grid-template-rows:repeat(${m[1]},minmax(0,1fr))`;
  if ((m = /^col-span-(\d+|full)$/.exec(c))) return m[1] === "full" ? "grid-column:1/-1" : `grid-column:span ${m[1]}/span ${m[1]}`;
  if ((m = /^row-span-(\d+)$/.exec(c))) return `grid-row:span ${m[1]}/span ${m[1]}`;
  if ((m = /^opacity-(\d+)$/.exec(c))) return `opacity:${Number(m[1]) / 100}`;
  if ((m = /^leading-(none|tight|snug|normal|relaxed|loose)$/.exec(c)))
    return `line-height:${({ none: 1, tight: 1.25, snug: 1.375, normal: 1.5, relaxed: 1.625, loose: 2 } as any)[m[1]]}`;
  if ((m = /^space-([xy])-(.+)$/.exec(c))) {
    const v = SPACING(m[2]);
    if (!v) return null;
    return m[1] === "x" ? `&>*+*{margin-left:${v}}` : `&>*+*{margin-top:${v}}`;
  }
  if ((m = /^(gap|gap-x|gap-y)-(.+)$/.exec(c))) {
    const v = SPACING(m[2]);
    if (!v) return null;
    return `${m[1] === "gap" ? "gap" : m[1] === "gap-x" ? "column-gap" : "row-gap"}:${v}`;
  }
  if ((m = /^(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml)-(.+)$/.exec(c))) {
    let v = SPACING(m[2]);
    if (!v) return null;
    if (neg) v = `-${v}`;
    const prop = m[1][0] === "p" ? "padding" : "margin";
    const s = m[1].slice(1);
    const sides: Record<string, string[]> = { "": [""], x: ["-left", "-right"], y: ["-top", "-bottom"], t: ["-top"], r: ["-right"], b: ["-bottom"], l: ["-left"] };
    return sides[s].map((sd) => `${prop}${sd}:${v}`).join(";");
  }
  if ((m = /^(w|h|min-w|min-h|max-h|size)-(.+)$/.exec(c))) {
    const v = SPACING(m[2]);
    if (!v) return null;
    if (m[1] === "size") return `width:${v};height:${v}`;
    const prop = { w: "width", h: "height", "min-w": "min-width", "min-h": "min-height", "max-h": "max-height" }[m[1]]!;
    return `${prop}:${v}`;
  }
  if ((m = /^(top|right|bottom|left|inset)-(.+)$/.exec(c))) {
    let v = SPACING(m[2]);
    if (!v) return null;
    if (neg) v = `-${v}`;
    return `${m[1]}:${v}`;
  }
  return null;
}

function collectClasses(html: string): Set<string> {
  const set = new Set<string>();
  const re = /class\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) for (const c of (m[2] ?? m[3]).split(/\s+/)) if (c) set.add(c);
  return set;
}

export function sketchCss(html: string, style: string | undefined): string {
  const rules: string[] = [];
  for (const cls of collectClasses(html)) {
    const r = rule(cls);
    if (!r) continue;
    // space-x/y の入れ子記法を展開
    if (r.includes("{&>*+*")) {
      const sel = r.slice(0, r.indexOf("{"));
      const body = r.slice(r.indexOf("&>*+*") + 5, -1);
      rules.push(`${sel}>*+*${body}}`);
    } else rules.push(r);
  }
  const look = SKETCH_STYLES[style ?? ""] ?? SKETCH_STYLES.pen;
  return BASE_SKETCH_CSS + look + rules.join("\n");
}

const SKETCH_STYLES: Record<string, string> = {
  pen: `:root{--pen:#2b2a26;--paper:#fffdf8;--font:"Comic Sans MS","Chalkboard SE","Segoe Print","Klee One","Yomogi",cursive}`,
  draft: `:root{--pen:#6b6a63;--paper:#ffffff;--font:ui-sans-serif,system-ui,sans-serif}`,
  marker: `:root{--pen:#1d1c19;--paper:#fffdf8;--font:"Marker Felt","Comic Sans MS","Yomogi",cursive}*{border-width:3px!important}`,
  blueprint: `:root{--pen:#e7f0ff;--paper:#1f4f9a;--font:ui-monospace,Menlo,monospace}body{background-image:linear-gradient(#ffffff14 1px,transparent 1px),linear-gradient(90deg,#ffffff14 1px,transparent 1px);background-size:20px 20px}`,
  comic: `:root{--pen:#111;--paper:#fff;--font:"Comic Sans MS","Yomogi",cursive}*{border-width:3px!important}`,
};

const BASE_SKETCH_CSS = `
*{box-sizing:border-box;margin:0;padding:0;border:0 solid var(--pen)}
html,body{background:var(--paper);color:var(--pen);font-family:var(--font);font-size:15px;line-height:1.35;overflow:hidden}
main{display:block;border:2.5px solid var(--pen);border-radius:12px;padding:16px;min-height:60px;position:relative}
h1{font-size:26px;font-weight:700;margin:4px 0}h2{font-size:21px;font-weight:700;margin:4px 0}h3{font-size:17px;font-weight:700;margin:3px 0}
h4,h5,h6{font-size:15px;font-weight:700}
h1:empty,h2:empty,h3:empty,h4:empty,h5:empty,h6:empty{height:14px;margin:6px 0;background:
 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='10'%3E%3Cpath d='M0 5 Q6 0 12 5 T24 5' fill='none' stroke='%23555' stroke-width='3'/%3E%3C/svg%3E") repeat-x left center;width:70%}
p,li{color:transparent;text-decoration:underline wavy;text-decoration-color:color-mix(in srgb,var(--pen) 55%,transparent);text-decoration-thickness:2px;text-underline-offset:-6px;margin:3px 0;user-select:none}
button,.btn,[role=button]{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:2px solid var(--pen);border-radius:10px;padding:6px 14px;background:transparent;font:inherit;color:inherit}
input,select,textarea{display:block;width:100%;border:2px solid var(--pen);border-radius:8px;padding:6px 10px;background:transparent;font:inherit;color:inherit;min-height:34px}
input[type=checkbox],input[type=radio]{display:inline-block;width:16px;height:16px;min-height:0;padding:0}
textarea{min-height:70px}
img,picture,video,canvas,svg,figure,.wb-img{display:block;border:2px solid var(--pen);border-radius:6px;min-height:60px;width:100%;
 background:linear-gradient(to top right,transparent calc(50% - 1px),var(--pen) 50%,transparent calc(50% + 1px)),linear-gradient(to bottom right,transparent calc(50% - 1px),var(--pen) 50%,transparent calc(50% + 1px))}
img{object-position:-9999px}
nav{display:flex;gap:16px;border-bottom:2px solid var(--pen);padding-bottom:6px;margin-bottom:8px}
nav>*{padding:2px 6px}
[aria-current]{border-bottom:3.5px solid var(--pen);font-weight:700}
ol.flex{counter-reset:s;list-style:none;gap:10px}
ol.flex>li{color:inherit;text-decoration:none;counter-increment:s;display:flex;align-items:center;gap:6px}
ol.flex>li::before{content:counter(s);width:22px;height:22px;border:2px solid var(--pen);border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
ol.flex>li[aria-current]::before{background:var(--pen);color:var(--paper)}
hr{border-top:2px solid var(--pen);margin:8px 0}
a{color:inherit}
table{border-collapse:collapse;width:100%}td,th{border:2px solid var(--pen);padding:4px 8px}
header,footer,section,aside,article,div{min-width:0}
`;

/** 画像・動画は中身を読み込まない「× の箱」に置き換える（読み込み失敗で書き出しが止まらないように） */
function placeholderMedia(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  for (const m of [...doc.body.querySelectorAll("img, video, picture, canvas, iframe, object, embed")]) {
    const d = doc.createElement("div");
    d.className = ("wb-img " + (m.getAttribute("class") ?? "")).trim();
    const st = m.getAttribute("style");
    if (st) d.setAttribute("style", st);
    m.replaceWith(d);
  }
  return doc.body.innerHTML;
}

export function sketchSrcdoc(html: string, style: string | undefined): string {
  html = placeholderMedia(html);
  // スクリプトは CSP でも sandbox でも止める。高さは親が contentDocument から測る
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${sketchCss(html, style)}</style></head><body>${html}</body></html>`;
}

export function mainTitle(html: string): string {
  const m = /<main[^>]*\stitle\s*=\s*("([^"]*)"|'([^']*)')/i.exec(html ?? "");
  return m ? (m[2] ?? m[3] ?? "") : "";
}
