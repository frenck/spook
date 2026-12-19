import { isNode, isScalar, parseDocument, visit } from "yaml";
import { iconId } from "./icon-catalog.ts";

const fields = new Set(["icon", "state_icon", "icon_on", "icon_off"]);

export function iconReferences(text: string) {
  return collectIcons(text, "preview");
}

export function iconValues(text: string) {
  return collectIcons(text, "edit");
}

function collectIcons(text: string, mode: "preview" | "edit") {
  const icons: { name: string; start: number; end: number }[] = [];
  if (!text.includes("icon")) return icons;
  const doc = parseDocument(text, { stringKeys: true });
  if (mode === "edit" && doc.errors.length) return icons;
  visit(doc, {
    Pair(_, { key, value }, parents) {
      if (!isScalar(key) || !fields.has(String(key.value))) return;
      if (!isScalar(value) || value.tag || !value.range || !iconId(value.value))
        return;
      if (!["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(value.type ?? ""))
        return;
      let [start, end] = value.range;
      if (mode === "edit") {
        if (
          key.tag ||
          key.anchor ||
          value.anchor ||
          parents.some((parent) => isNode(parent) && parent.anchor)
        )
          return;
        if (value.type !== "PLAIN") {
          start++;
          end--;
        }
        if (text.slice(start, end) !== value.value) return;
      }
      icons.push({ name: value.value, start, end });
      if (mode === "preview" && icons.length >= 64) return visit.BREAK;
    },
  });
  return icons;
}

export function iconPosition(text: string, cursor: number) {
  const line = text.lastIndexOf("\n", cursor - 1) + 1;
  const before = text.slice(line, cursor);
  // A quoted flow key can be followed immediately by a colon and an ID.
  const head = /[a-zA-Z0-9_:-]+$/.exec(before)?.[0] ?? "";
  const tail = /^[a-zA-Z0-9_:-]+/.exec(text.slice(cursor))?.[0] ?? "";
  if (iconId(head.replace(/^:/, "") + tail)) {
    const icon = iconValues(text).find(
      ({ start, end }) => start <= cursor && cursor <= end,
    );
    if (!icon) return;
    const { start, end, name } = icon;
    return { start, end, query: text.slice(start, cursor), value: name };
  }

  const match =
    /(?:^|[\s{,])["']?(?:icon|state_icon|icon_on|icon_off)["']?[ \t]*:[ \t]*(["']?)([a-zA-Z0-9_-]*(?::[\p{L}\p{M}\p{N}_-]*)?|[\p{L}\p{M}\p{N}_-]+)$/u.exec(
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
  // A trailing colon can turn a partial icon into a YAML mapping. Substitute
  // a plain value while checking that it really belongs to an icon key.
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
