import { isScalar, parseDocument, visit } from "yaml";
import type { EditorClient } from "../protocol/client.ts";

export function iconReferences(text: string) {
  const icons: { name: string; start: number; end: number }[] = [];
  if (!text.includes("mdi:")) return icons;
  const doc = parseDocument(text, { stringKeys: true });
  visit(doc, {
    Pair(_, { key, value }) {
      if (
        !isScalar(key) ||
        !["icon", "state_icon", "icon_on", "icon_off"].includes(
          String(key.value),
        )
      )
        return;
      if (!isScalar(value) || !value.range || typeof value.value !== "string")
        return;
      const match = /^mdi:([a-z0-9-]{1,100})$/.exec(value.value);
      if (
        !match ||
        !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(value.type ?? "")
      )
        return;
      icons.push({
        name: match[1],
        start: value.range[0],
        end: value.range[1],
      });
      if (icons.length >= 64) return visit.BREAK;
    },
  });
  return icons;
}

// Never interpret markup supplied by a remote home. Only SVG path commands
// and their numeric arguments belong in the drawing.
export function iconImage(path: unknown, dark: boolean) {
  if (
    typeof path !== "string" ||
    path.length > 32768 ||
    !/^[Mm][MmZzLlHhVvCcSsQqTtAa0-9., +eE\r\n\t-]+$/.test(path)
  )
    return;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><path fill="${dark ? "#c8c8c8" : "#505050"}" d="${path}"/></svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}

export function iconPaths(client: Pick<EditorClient, "request">) {
  const cache = new Map<string, string | undefined>();
  return async (names: string[]) => {
    const missing = [...new Set(names)].filter((name) => !cache.has(name));
    if (missing.length) {
      const paths = await client.request<Record<string, unknown>>(
        "spook/editor/mdi_paths",
        { names: missing },
      );
      if (cache.size + missing.length > 512) cache.clear();
      for (const name of missing) {
        const path = paths?.[name];
        cache.set(
          name,
          typeof path === "string" && path.length <= 32768 ? path : undefined,
        );
      }
    }
    return cache;
  };
}
