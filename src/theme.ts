/**
 * Adaption terminal theme.
 *
 * Palette: mostly neutral with soft pastel accents and a blue-to-blush signature gradient.
 * Calm, airy, and precise — never saturated primaries.
 */

export type Rgb = readonly [number, number, number];

export const PALETTE = {
  // Neutrals
  ink: [26, 23, 24] as Rgb,         // #1A1718
  charcoal: [55, 55, 55] as Rgb,    // #373737
  gray: [122, 122, 122] as Rgb,     // #7A7A7A
  silver: [196, 196, 196] as Rgb,   // #C4C4C4
  mist: [217, 217, 217] as Rgb,     // #D9D9D9
  offWhite: [250, 250, 250] as Rgb, // #FAFAFA
  white: [255, 255, 255] as Rgb,    // #FFFFFF

  // Soft pastel accents
  deepBlue: [36, 63, 80] as Rgb,    // #243F50 (gradient start)
  steelBlue: [83, 133, 168] as Rgb, // #5385A8 (gradient stop)
  blue: [82, 166, 212] as Rgb,      // #52A6D4 (subheads, links)
  sky: [133, 201, 238] as Rgb,      // #85C9EE (primary accent)
  periwinkle: [185, 206, 248] as Rgb, // #B9CEF8 (card borders, soft highlights)
  orchid: [218, 162, 207] as Rgb,   // #DAA2CF (gradient stop)
  blush: [255, 196, 239] as Rgb,    // #FFC4EF (pastel blush accent)
  sage: [127, 181, 179] as Rgb,     // #7FB5B3 (success / detected)
  amber: [252, 183, 35] as Rgb,     // #FCB723 (warning)
  coral: [247, 102, 102] as Rgb,    // #F76666 (error)
} as const;

export type ColorLevel = 'none' | '256' | 'truecolor';

export function detectColorLevel(env = process.env, isTTY = Boolean(process.stdout.isTTY)): ColorLevel {
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') {
    return 'truecolor';
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 'none';
  if (env.TERM === 'dumb') return 'none';
  if (!isTTY && !env.CI) return 'none';
  const colorTerm = (env.COLORTERM ?? "").toLowerCase();
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 'truecolor';
  const termProg = (env.TERM_PROGRAM ?? "").toLowerCase();
  if (
    termProg.includes('iterm') ||
    termProg.includes('vscode') ||
    termProg.includes('cursor') ||
    termProg.includes('ghostty') ||
    termProg.includes('wezterm') ||
    termProg.includes('warp') ||
    termProg.includes('alacritty') ||
    termProg.includes('kitty') ||
    termProg.includes('rex') ||
    Boolean(env.WT_SESSION)
  ) {
    return 'truecolor';
  }
  if ((env.TERM ?? '').includes('256color') || env.CI) return '256';
  return 'truecolor';
}

function rgbToAnsi256([r, g, b]: Rgb): number {
  // Map grayscale closely when channels are nearly equal
  if (Math.abs(r - g) < 10 && Math.abs(g - b) < 10 && Math.abs(r - b) < 10) {
    const avg = Math.round((r + g + b) / 3);
    if (avg < 8) return 16;
    if (avg > 248) return 231;
    return Math.round(((avg - 8) / 247) * 24) + 232;
  }
  const ri = Math.round((r / 255) * 5);
  const gi = Math.round((g / 255) * 5);
  const bi = Math.round((b / 255) * 5);
  return 16 + 36 * ri + 6 * gi + bi;
}

export function fg(rgb: Rgb, text: string, level = detectColorLevel()): string {
  if (level === 'none' || !text) return text;
  if (level === 'truecolor') {
    return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m${text}\x1b[39m`;
  }
  return `\x1b[38;5;${rgbToAnsi256(rgb)}m${text}\x1b[39m`;
}

export function style(code: string, close: string, text: string, level = detectColorLevel()): string {
  if (level === 'none' || !text) return text;
  return `\x1b[${code}m${text}\x1b[${close}m`;
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

export function sampleGradient(stops: readonly Rgb[], t: number): Rgb {
  const clamped = Math.max(0, Math.min(1, t));
  if (stops.length === 1) return stops[0];
  const scaled = clamped * (stops.length - 1);
  const i = Math.min(Math.floor(scaled), stops.length - 2);
  return lerpRgb(stops[i], stops[i + 1], scaled - i);
}

// Signature Adaption gradient: Blue -> Sky -> Periwinkle -> Orchid -> Blush Pink
export const SIGNATURE_GRADIENT: readonly Rgb[] = [
  PALETTE.steelBlue,
  PALETTE.sky,
  PALETTE.periwinkle,
  PALETTE.orchid,
  PALETTE.blush,
];

export function gradientText(text: string, stops: readonly Rgb[] = SIGNATURE_GRADIENT): string {
  const level = detectColorLevel();
  if (level === 'none' || text.length === 0) return text;
  const chars = Array.from(text);
  const denom = Math.max(chars.length - 1, 1);
  return chars
    .map((ch, idx) => (ch === " " ? ch : fg(sampleGradient(stops, idx / denom), ch, level)))
    .join("");
}

export const theme = {
  sky: (s: string) => fg(PALETTE.sky, s),
  blue: (s: string) => fg(PALETTE.blue, s),
  periwinkle: (s: string) => fg(PALETTE.periwinkle, s),
  blush: (s: string) => fg(PALETTE.blush, s),
  sage: (s: string) => fg(PALETTE.sage, s),
  warn: (s: string) => fg(PALETTE.amber, s),
  error: (s: string) => fg(PALETTE.coral, s),
  muted: (s: string) => fg(PALETTE.gray, s),
  silver: (s: string) => fg(PALETTE.silver, s),
  mist: (s: string) => fg(PALETTE.mist, s),
  primary: (s: string) => fg(PALETTE.offWhite, s),
  bold: (s: string) => style('1', '22', s),
  dim: (s: string) => style('2', '22', s),
  strike: (s: string) => style('9', '29', s),
  inverse: (s: string) => style('7', '27', s),
  gradient: (s: string) => gradientText(s),
};

/** Apple Terminal misaligns half-block rows; fall back to lowercase wordmark. */
export function supportsHalfBlockLogo(): boolean {
  return !(process.platform === 'darwin' && process.env.TERM_PROGRAM === 'Apple_Terminal');
}

/**
 * Authentic 16x16 Adaption dot-grid mark (from models.dev/providers/adaption/logo.svg),
 * tinted vertically with the Adaption signature blue-to-blush gradient.
 */
export function renderAdaptionHeader(version: string, subtitle: string): string {
  const level = detectColorLevel();
  const wordmark = `${theme.bold("adaption")} ${theme.muted("·")} ${theme.sky("adapter")} ${theme.muted(`v${version}`)}`;
  const sub = theme.muted(subtitle);
  const rule = gradientText("─".repeat(48));

  if (!supportsHalfBlockLogo()) {
    return `\n  ${wordmark}\n  ${sub}\n  ${rule}\n`;
  }

  // 16x16 half-block constellation (8 rows with blank tier gaps)
  const markRows = [
    "▄▄  ▄  ▄▄▄▄▄███▄",
    "▀▀  ▀  ▀▀▀▀▀███▀",
    "                ",
    "▄▄▄▄▄▄███▄  ▄██▄",
    "▀▀▀▀▀▀███▀  ▀██▀",
    "                ",
    "▄██▄  ▄██▄  ▄██▄",
    "▀██▀  ▀██▀  ▀██▀",
  ];

  const colored = markRows.map((row, idx) => {
    if (!row.trim()) return row;
    const color = sampleGradient(SIGNATURE_GRADIENT, idx / (markRows.length - 1));
    return fg(color, row, level);
  });

  const lines = [
    "",
    `  ${colored[0]}   ${wordmark}`,
    `  ${colored[1]}   ${sub}`,
    `  ${colored[2]}`,
    `  ${colored[3]}   ${theme.silver("Everything intelligent adapts. So should AI.")}`,
    `  ${colored[4]}`,
    `  ${colored[5]}`,
    `  ${colored[6]}`,
    `  ${colored[7]}   ${gradientText("─".repeat(42))}`,
    "",
  ];
  return lines.join("\n");
}
