// 色・文字サイズの定義（Whiteboard の名前付きカラーを再現）

export const FILLS: Record<string, string> = {
  yellow: "#FCE38A",
  peach: "#FFCFA8",
  pink: "#F9C4D8",
  green: "#BFE8C6",
  blue: "#BCD8F6",
  purple: "#D9CCF5",
  white: "#ECEBE6", // 「プレーングレー」
};

// セクション背景は淡く
export const SECTION_FILLS: Record<string, string> = {
  yellow: "#FFF8DC",
  peach: "#FFF0E3",
  pink: "#FDEDF3",
  green: "#ECF8EE",
  blue: "#EBF3FC",
  purple: "#F2EEFC",
  white: "#F6F5F1",
};

export const INKS: Record<string, string> = {
  ink: "#26251F",
  terracotta: "#C4623F",
  blue: "#2F6BD8",
  green: "#2D8A4E",
  purple: "#7A52D1",
};

export const TEXT_SIZES: Record<string, number> = {
  small: 14,
  body: 16,
  large: 28,
  title: 48,
  huge: 96,
};

export const HEX = /^#[0-9a-fA-F]{6}$/;

export function fillColor(c: unknown, fallback = "green"): string {
  if (typeof c === "string") {
    if (HEX.test(c)) return c;
    if (FILLS[c]) return FILLS[c];
  }
  return FILLS[fallback];
}

export function sectionFill(c: unknown): string {
  if (typeof c === "string") {
    if (HEX.test(c)) return c;
    if (SECTION_FILLS[c]) return SECTION_FILLS[c];
  }
  return SECTION_FILLS.white;
}

export function inkColor(c: unknown, fallback = "ink"): string {
  if (typeof c === "string") {
    if (HEX.test(c)) return c;
    if (INKS[c]) return INKS[c];
    if (FILLS[c]) return FILLS[c];
  }
  return INKS[fallback];
}

/** 背景色の上で読める文字色 */
export function readableOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return l > 0.6 ? "#26251F" : "#FFFFFF";
}

export function textSize(s: unknown, fallback = 16): number {
  if (typeof s === "string" && TEXT_SIZES[s]) return TEXT_SIZES[s];
  return fallback;
}

export const FILL_NAMES = Object.keys(FILLS);
export const INK_NAMES = Object.keys(INKS);
