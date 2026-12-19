import { isNode, isScalar, isSeq, parseDocument, visit } from "yaml";

export type RGB = [number, number, number];
type Span = { start: number; end: number };
export type ColorValue = Span & { rgb: RGB; channels?: Span[] };

const nonHex = new Set([
  "rgb_color",
  "rgbw_color",
  "rgbww_color",
  "hs_color",
  "xy_color",
  "state_color",
]);

function hexColor(text: string, value: unknown): ColorValue | undefined {
  if (!isScalar(value) || !value.range) return;
  const [start, end] = value.range;
  const match = /^(["'])#([\da-f]{3}|[\da-f]{6})\1$/i.exec(
    text.slice(start, end),
  );
  if (!match) return;
  const digits = match[2];
  const full = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  const n = parseInt(full, 16);
  return { start, end, rgb: [n >> 16, (n >> 8) & 255, n & 255] };
}

function rgbColor(text: string, value: unknown): ColorValue | undefined {
  if (!isSeq(value) || value.items.length !== 3) return;
  const channels: Span[] = [];
  const rgb: RGB = [0, 0, 0];
  for (const [index, item] of value.items.entries()) {
    if (
      !isScalar(item) ||
      item.tag ||
      item.anchor ||
      !item.range ||
      typeof item.value !== "number"
    )
      return;
    const [start, end] = item.range;
    if (!/^(0|[1-9]\d{0,2})$/.test(text.slice(start, end)) || item.value > 255)
      return;
    channels.push({ start, end });
    rgb[index] = item.value;
  }
  return { start: channels[0].start, end: channels[2].end, channels, rgb };
}

export function colorValues(text: string): ColorValue[] {
  const doc = parseDocument(text, { stringKeys: true });
  if (doc.errors.length) return [];
  const colors: ColorValue[] = [];
  visit(doc, {
    // A tagged value can be a secret key. Editing an anchor also changes
    // every alias using it, including aliases in unrelated mappings.
    Node(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
    },
    Pair(_, { key, value }) {
      if (
        !isScalar(key) ||
        key.tag ||
        typeof key.value !== "string" ||
        !isNode(value) ||
        value.tag ||
        value.anchor
      )
        return visit.SKIP;
      const name = key.value;
      let color: ColorValue | undefined;
      if (name === "rgb_color") color = rgbColor(text, value);
      else if (
        name === "color" ||
        (name.endsWith("_color") && !nonHex.has(name))
      )
        color = hexColor(text, value);
      if (color) colors.push(color);
      if (colors.length >= 500) return visit.BREAK;
    },
  });
  return colors;
}

export function colorText(text: string, value: ColorValue, rgb: RGB) {
  const { start, end, channels } = value;
  let result = text.slice(start, end);
  if (channels) {
    // Replace from the right so comments and separators keep their offsets.
    for (let i = 2; i >= 0; i--) {
      const part = channels[i];
      result =
        result.slice(0, part.start - start) +
        rgb[i] +
        result.slice(part.end - start);
    }
    return result;
  }
  let hex = rgb.map((n) => n.toString(16).padStart(2, "0")).join("");
  if (result.length === 6 && rgb.every((n) => n % 17 === 0))
    hex = hex[0] + hex[2] + hex[4];
  if (/[A-F]/.test(result)) hex = hex.toUpperCase();
  return result[0] + "#" + hex + result[0];
}
