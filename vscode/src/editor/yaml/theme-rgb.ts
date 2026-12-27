import type { ColorValue, RGB } from "./color-values.ts";

// Match the entire YAML scalar. Keep the function, quotes and alpha outside
// the editable range so colorText can replace only the three channels.
const literal =
  /^(["']?)(rgba?)\([ \t]*(\d{1,3})[ \t]*,[ \t]*(\d{1,3})[ \t]*,[ \t]*(\d{1,3})[ \t]*(?:,[ \t]*(0|1|0?\.\d+|1\.0+)[ \t]*)?\)\1$/di;

export function themeRgb(
  text: string,
  start: number,
  end: number,
): ColorValue | undefined {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= end ||
    end > text.length
  )
    return;
  const match = literal.exec(text.slice(start, end));
  if (!match?.indices) return;
  const alpha = match.indices[6];
  if ((match[2].toLowerCase() === "rgba") !== !!alpha) return;
  const rgb: RGB = [0, 0, 0];
  const channels = [];
  for (let i = 0; i < 3; i++) {
    const digits = match[i + 3];
    const place = match.indices[i + 3];
    if (!place || /^0\d/.test(digits) || Number(digits) > 255) return;
    rgb[i] = Number(digits);
    channels.push({ start: start + place[0], end: start + place[1] });
  }
  return {
    start: channels[0].start,
    end: channels[2].end,
    channels,
    rgb,
    ...(alpha && {
      alpha: Number(match[6]),
      alphaChannel: { start: start + alpha[0], end: start + alpha[1] },
    }),
  };
}
