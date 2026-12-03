// Exact 16-row monochrome pixel glyph bitmaps for Minecraft 1.7–1.8
// (unicode_page_26.png / unicode_page_27.png + glyph_sizes.bin horizontal bounds, GNU Unifont).
// Each SVG path is pre-cropped to its glyph_sizes.bin column span [0..w) on a 16-unit vertical grid.

export type McGlyphData = {
  readonly w: number;
  readonly d: string;
};

export const MC_GLYPHS: Readonly<Record<string, McGlyphData>> = {
  "\u2726": { // ✦ (Micet+)
    w: 15,
    d: "M7 0h1v1h-1zM6 1h3v1h-3zM6 2h3v1h-3zM5 3h5v1h-5zM5 4h5v1h-5zM3 5h9v1h-9zM1 6h13v1h-13zM0 7h15v1h-15zM1 8h13v1h-13zM3 9h9v1h-9zM5 10h5v1h-5zM5 11h5v1h-5zM6 12h3v1h-3zM6 13h3v1h-3zM7 14h1v1h-1z",
  },
  "\u262A": { // ☪ (Mythic)
    w: 8,
    d: "M3 4h4v1h-4zM2 5h1v1h-1zM7 5h1v1h-1zM1 6h1v1h-1zM0 7h2v1h-2zM6 7h1v1h-1zM0 8h2v1h-2zM5 8h3v1h-3zM0 9h2v1h-2zM6 9h1v1h-1zM1 10h1v1h-1zM2 11h1v1h-1zM7 11h1v1h-1zM3 12h4v1h-4z",
  },
  "\u273F": { // ✿ (Sakura)
    w: 15,
    d: "M6 0h3v1h-3zM5 1h5v1h-5zM4 2h7v1h-7zM1 3h3v1h-3zM5 3h5v1h-5zM11 3h3v1h-3zM0 4h15v1h-15zM0 5h6v1h-6zM9 5h6v1h-6zM0 6h4v1h-4zM11 6h4v1h-4zM1 7h3v1h-3zM11 7h3v1h-3zM3 8h2v1h-2zM10 8h2v1h-2zM2 9h5v1h-5zM8 9h5v1h-5zM1 10h13v1h-13zM1 11h6v1h-6zM8 11h6v1h-6zM1 12h6v1h-6zM8 12h6v1h-6zM2 13h4v1h-4zM9 13h4v1h-4z",
  },
  "\u26A1": { // ⚡ (FLASH)
    w: 6,
    d: "M5 4h1v1h-1zM4 5h1v1h-1zM3 6h1v1h-1zM2 7h1v1h-1zM1 8h1v1h-1zM0 9h6v1h-6zM4 10h1v1h-1zM3 11h1v1h-1zM2 12h1v1h-1zM1 13h1v1h-1zM0 14h1v1h-1z",
  },
  "\u263E": { // ☾ (Eclipse)
    w: 6,
    d: "M3 4h3v1h-3zM2 5h2v1h-2zM1 6h2v1h-2zM0 7h1v1h-1zM2 7h1v1h-1zM0 8h1v1h-1zM2 8h1v1h-1zM0 9h1v1h-1zM2 9h1v1h-1zM0 10h1v1h-1zM2 10h1v1h-1zM1 11h2v1h-2zM2 12h2v1h-2zM3 13h3v1h-3z",
  },
  "\u2694": { // ⚔ (Inferno)
    w: 13,
    d: "M0 1h1v1h-1zM12 1h1v1h-1zM1 2h1v1h-1zM11 2h1v1h-1zM2 3h1v1h-1zM10 3h1v1h-1zM3 4h1v1h-1zM9 4h1v1h-1zM4 5h1v1h-1zM8 5h1v1h-1zM5 6h1v1h-1zM7 6h1v1h-1zM6 7h1v1h-1zM5 8h1v1h-1zM7 8h1v1h-1zM4 9h1v1h-1zM8 9h1v1h-1zM1 10h1v1h-1zM3 10h1v1h-1zM9 10h1v1h-1zM11 10h1v1h-1zM2 11h1v1h-1zM10 11h1v1h-1zM1 12h1v1h-1zM3 12h1v1h-1zM9 12h1v1h-1zM11 12h1v1h-1zM0 13h1v1h-1zM12 13h1v1h-1z",
  },
  "\u2764": { // ❤ (Heart)
    w: 15,
    d: "M2 2h4v1h-4zM9 2h4v1h-4zM1 3h6v1h-6zM8 3h6v1h-6zM0 4h15v1h-15zM0 5h15v1h-15zM0 6h15v1h-15zM1 7h13v1h-13zM1 8h13v1h-13zM2 9h11v1h-11zM3 10h9v1h-9zM4 11h7v1h-7zM5 12h5v1h-5zM6 13h3v1h-3zM7 14h1v1h-1z",
  },
  "\u26A0": { // ⚠ (Warning)
    w: 13,
    d: "M6 1h1v1h-1zM5 2h1v1h-1zM7 2h1v1h-1zM5 3h1v1h-1zM7 3h1v1h-1zM4 4h1v1h-1zM8 4h1v1h-1zM4 5h1v1h-1zM8 5h1v1h-1zM3 6h1v1h-1zM6 6h1v1h-1zM9 6h1v1h-1zM3 7h1v1h-1zM6 7h1v1h-1zM9 7h1v1h-1zM2 8h1v1h-1zM6 8h1v1h-1zM10 8h1v1h-1zM2 9h1v1h-1zM6 9h1v1h-1zM10 9h1v1h-1zM1 10h1v1h-1zM6 10h1v1h-1zM11 10h1v1h-1zM1 11h1v1h-1zM11 11h1v1h-1zM0 12h1v1h-1zM6 12h1v1h-1zM12 12h1v1h-1zM0 13h1v1h-1zM12 13h1v1h-1zM0 14h13v1h-13z",
  },
  "\u2714": { // ✔ (Verified)
    w: 15,
    d: "M13 4h1v1h-1zM12 5h3v1h-3zM1 6h1v1h-1zM11 6h3v1h-3zM0 7h3v1h-3zM10 7h3v1h-3zM0 8h3v1h-3zM9 8h3v1h-3zM1 9h3v1h-3zM8 9h3v1h-3zM1 10h3v1h-3zM7 10h3v1h-3zM2 11h3v1h-3zM6 11h3v1h-3zM2 12h6v1h-6zM3 13h4v1h-4zM4 14h2v1h-2z",
  },
  "\u262F": { // ☯ (YinYang)
    w: 13,
    d: "M3 2h7v1h-7zM2 3h1v1h-1zM10 3h1v1h-1zM1 4h1v1h-1zM11 4h1v1h-1zM1 5h1v1h-1zM11 5h1v1h-1zM0 6h1v1h-1zM3 6h2v1h-2zM9 6h1v1h-1zM12 6h1v1h-1zM0 7h1v1h-1zM2 7h4v1h-4zM12 7h1v1h-1zM0 8h7v1h-7zM11 8h2v1h-2zM0 9h3v1h-3zM4 9h4v1h-4zM10 9h3v1h-3zM0 10h13v1h-13zM1 11h11v1h-11zM2 12h9v1h-9zM3 13h7v1h-7z",
  },
  "\u2744": { // ❄ (Snowflake)
    w: 15,
    d: "M7 1h1v1h-1zM5 2h1v1h-1zM7 2h1v1h-1zM9 2h1v1h-1zM6 3h3v1h-3zM0 4h2v1h-2zM4 4h1v1h-1zM7 4h1v1h-1zM10 4h1v1h-1zM13 4h2v1h-2zM2 5h2v1h-2zM7 5h1v1h-1zM11 5h2v1h-2zM1 6h1v1h-1zM4 6h2v1h-2zM7 6h1v1h-1zM9 6h2v1h-2zM13 6h1v1h-1zM6 7h3v1h-3zM1 8h1v1h-1zM4 8h2v1h-2zM7 8h1v1h-1zM9 8h2v1h-2zM13 8h1v1h-1zM2 9h2v1h-2zM7 9h1v1h-1zM11 9h2v1h-2zM0 10h2v1h-2zM4 10h1v1h-1zM7 10h1v1h-1zM10 10h1v1h-1zM13 10h2v1h-2zM6 11h3v1h-3zM5 12h1v1h-1zM7 12h1v1h-1zM9 12h1v1h-1zM7 13h1v1h-1z",
  },
  "\u265A": { // ♚ (Crown)
    w: 7,
    d: "M3 1h1v1h-1zM2 2h3v1h-3zM0 3h1v1h-1zM3 3h1v1h-1zM6 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM0 5h7v1h-7zM0 6h7v1h-7zM1 7h5v1h-5zM1 8h5v1h-5zM1 9h5v1h-5zM0 10h7v1h-7zM0 11h7v1h-7zM0 12h7v1h-7zM0 13h7v1h-7z",
  },
  "\u2600": { // ☀ (Sun)
    w: 7,
    d: "M3 2h1v1h-1zM0 3h1v1h-1zM3 3h1v1h-1zM6 3h1v1h-1zM1 4h1v1h-1zM5 4h1v1h-1zM2 6h3v1h-3zM1 7h5v1h-5zM1 8h5v1h-5zM2 9h3v1h-3zM1 11h1v1h-1zM5 11h1v1h-1zM0 12h1v1h-1zM3 12h1v1h-1zM6 12h1v1h-1zM3 13h1v1h-1z",
  },
  "\u2756": { // ❖ (Diamond)
    w: 13,
    d: "M6 1h1v1h-1zM5 2h3v1h-3zM4 3h5v1h-5zM5 4h3v1h-3zM2 5h1v1h-1zM6 5h1v1h-1zM10 5h1v1h-1zM1 6h3v1h-3zM9 6h3v1h-3zM0 7h5v1h-5zM8 7h5v1h-5zM1 8h3v1h-3zM9 8h3v1h-3zM2 9h1v1h-1zM6 9h1v1h-1zM10 9h1v1h-1zM5 10h3v1h-3zM4 11h5v1h-5zM5 12h3v1h-3zM6 13h1v1h-1z",
  },
};

export type McTextSegment =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "glyph"; readonly char: string; readonly glyph: McGlyphData };

export function splitMcText(text: string): McTextSegment[] {
  const segments: McTextSegment[] = [];
  let buffer = "";

  for (const ch of text) {
    const glyph = MC_GLYPHS[ch];
    if (glyph) {
      if (buffer) {
        segments.push({ type: "text", value: buffer });
        buffer = "";
      }
      segments.push({ type: "glyph", char: ch, glyph });
    } else {
      buffer += ch;
    }
  }
  if (buffer) segments.push({ type: "text", value: buffer });
  return segments;
}
