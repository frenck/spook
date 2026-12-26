import { isNode, isScalar, visit } from "yaml";

import { lineStart } from "../yaml/lines.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import { iconId } from "./icon-catalog.ts";

type Yaml = YamlDocument;

const fields = new Set(["icon", "state_icon", "icon_on", "icon_off"]);

// The tree of the text comes along when there is one already.
export function iconReferences(text: string, tree?: () => Yaml) {
  return collectIcons(text, "preview", tree);
}

export function iconValues(text: string, tree?: () => Yaml) {
  return collectIcons(text, "edit", tree);
}

function collectIcons(
  text: string,
  mode: "preview" | "edit",
  tree: () => Yaml = () => parseYaml(text),
) {
  const icons: { name: string; start: number; end: number }[] = [];
  if (!text.includes("icon")) return icons;
  const doc = tree();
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
    },
  });
  return icons;
}

export function iconPosition(text: string, cursor: number, tree?: () => Yaml) {
  const line = lineStart(text, cursor);
  const before = text.slice(line, cursor);
  // A quoted flow key can be followed immediately by a colon and an ID.
  let startOfToken = before.length;
  while (startOfToken && /[a-zA-Z0-9_:-]/.test(before[startOfToken - 1]))
    startOfToken--;
  const head = before.slice(startOfToken);
  const tail = /^[a-zA-Z0-9_:-]+/.exec(text.slice(cursor))?.[0] ?? "";
  if (iconId(head.replace(/^:/, "") + tail)) {
    const icon = iconValues(text, tree).find(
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
  if (!suffix || suffix.index !== 0 || quote !== suffix[2]) return;
  const start = cursor - query.length;
  const end = cursor + suffix[1].length;
  const value = text.slice(start, end);
  if (!/^[\p{L}\p{M}\p{N}_-]*(?::[\p{L}\p{M}\p{N}_-]*)?$/u.test(value)) return;
  // A trailing colon can turn a partial icon into a YAML mapping. Substitute
  // a plain value while checking that it really belongs to an icon key.
  const probe = text.slice(0, start) + "mdi:home" + text.slice(end);
  if (iconValues(probe).some((icon) => icon.start === start))
    return { start, end, query, value };
}
