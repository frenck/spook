import { compareText } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { attributePreview, attributeTemplate, display } from "./attributes.ts";

type Row = { key: number; label: string; description: string };

// Consume the same compact events as entityFeed. Keep raw names for templates
// in the extension host, and discard raw values before caching anything.
export function liveAttributes(id: string) {
  const values = new Map<string, Row>();
  let nextKey = 0;
  let present = false;

  function clear() {
    present = false;
    values.clear();
  }

  function merge(attributes: unknown) {
    if (!mapping(attributes)) return;
    for (const [name, value] of Object.entries(attributes)) {
      values.set(name, {
        key: values.get(name)?.key ?? ++nextKey,
        label: display(name),
        description: attributePreview(name, value),
      });
    }
  }

  function update(event: unknown) {
    if (!mapping(event)) return;
    if (Array.isArray(event.r) && event.r.includes(id)) return clear();
    if (mapping(event.a) && Object.hasOwn(event.a, id)) {
      clear();
      const added = event.a[id];
      if (!mapping(added) || typeof added.s !== "string") return;
      present = true;
      return merge(added.a);
    }
    const delta = mapping(event.c) && event.c[id];
    if (!present || !mapping(delta)) return;
    const patch = delta["+"] ?? {};
    if (!mapping(patch) || (patch.s != null && typeof patch.s !== "string"))
      return clear();
    merge(patch.a);
    const removed = delta["-"];
    if (mapping(removed) && Array.isArray(removed.a))
      for (const name of removed.a)
        if (typeof name === "string") values.delete(name);
  }

  function template(key: unknown) {
    for (const [name, row] of values)
      if (row.key === key) return attributeTemplate(id, name);
  }

  return {
    update,
    clear,
    template,
    rows: () =>
      [...values.values()].sort((a, b) => compareText(a.label, b.label)),
  };
}
