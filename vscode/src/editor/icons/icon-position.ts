import { isScalar, parseDocument, visit } from "yaml";
import { iconId } from "./icon-catalog.ts";

const fields = new Set(["icon", "state_icon", "icon_on", "icon_off"]);

export function iconReferences(text: string) {
  const icons: { name: string; start: number; end: number }[] = [];
  if (!text.includes("icon")) return icons;
  const doc = parseDocument(text, { stringKeys: true });
  visit(doc, {
    Pair(_, { key, value }) {
      if (!isScalar(key) || !fields.has(String(key.value))) return;
      if (!isScalar(value) || value.tag || !value.range || !iconId(value.value))
        return;
      if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(value.type ?? ""))
        return;
      icons.push({
        name: value.value,
        start: value.range[0],
        end: value.range[1],
      });
      if (icons.length >= 64) return visit.BREAK;
    },
  });
  return icons;
}

// A trailing colon can turn a partial icon into a YAML mapping. Substitute
// a plain value while checking that it really belongs to an icon key.
export function iconPosition(text: string, cursor: number) {
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  const before = text.slice(line, cursor);
  const match =
    /(?:^|[\s{,])(?:icon|state_icon|icon_on|icon_off):[ \t]+(["']?)([a-zA-Z0-9_-]*(?::[\p{L}\p{M}\p{N}_-]*)?|[\p{L}\p{M}\p{N}_-]+)$/u.exec(
      before,
    );
  if (!match) return;
  const [, quote, query] = match;
  const suffix = /^([a-zA-Z0-9_:-]*)(["']?)(?=\s*(?:#|[,}\]]|$))/m.exec(
    text.slice(cursor),
  );
  if (!suffix || quote !== suffix[2]) return;
  const start = cursor - query.length;
  const end = cursor + suffix[1].length;
  const value = text.slice(start, end);
  if (!/^[\p{L}\p{M}\p{N}_-]*(?::[\p{L}\p{M}\p{N}_-]*)?$/u.test(value)) return;
  const doc = parseDocument(
    text.slice(0, start) + "placeholder" + text.slice(end),
    { stringKeys: true, prettyErrors: false },
  );
  let found = false;
  visit(doc, {
    Pair(_, pair) {
      if (
        isScalar(pair.key) &&
        fields.has(String(pair.key.value)) &&
        isScalar(pair.value) &&
        pair.value.range?.[0] === start - quote.length
      ) {
        found = true;
        return visit.BREAK;
      }
    },
  });
  if (found) return { start, end, query, value };
}
