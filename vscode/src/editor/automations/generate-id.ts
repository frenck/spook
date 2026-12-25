import { lineStart } from "../yaml/lines.ts";
import { type EntityFile, entityIdEdit } from "./entity-id.ts";
import { idPosition } from "./recipes.ts";

export function generateId(
  text: string,
  offset: number,
  kind: Parameters<typeof idPosition>[2],
  managed: boolean,
  uuid: () => string = () => crypto.randomUUID(),
  file?: EntityFile,
) {
  function fresh() {
    for (let attempt = 0; attempt < 4; attempt++) {
      const id = uuid();
      if (!text.includes(id)) return id;
    }
  }

  if (!managed && file) {
    const entity = entityIdEdit(text, offset, file, fresh);
    if (entity || file.area === "template" || file.area === "scene")
      return entity;
  }

  const empty = idPosition(text, offset, kind, managed);
  if (empty) {
    const id = fresh();
    if (id) return { offset: empty.offset, text: empty.prefix + id };
    return;
  }

  // Probe the new key in place so the same YAML checks reject action data,
  // existing IDs, managed root identities and ambiguous mappings.
  const start = lineStart(text, offset);
  const line = text.slice(start).split(/\r?\n/, 1)[0];
  const match = /^( *(?:- +)?)(alias|trigger|platform):(?: |$)/.exec(line);
  if (!match || / #/.test(line.slice(0, offset - start + 1))) return;
  const at = start + match[1].length;
  const suffix =
    (text.includes("\r\n") ? "\r\n" : "\n") + " ".repeat(match[1].length);
  const probe = text.slice(0, at) + "id:" + suffix + text.slice(at);
  const target = idPosition(probe, at, kind, managed);
  if (!target || (target.section === "root" && match[2] !== "alias")) return;
  const id = fresh();
  if (id) return { offset: at, text: "id: " + id + suffix };
}
