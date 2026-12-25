import { isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { sceneDefinitions } from "../navigation/entities/scenes.ts";
import { templateDefinitions } from "../navigation/entities/templates.ts";

export type EntityFile = { area: string; path: string };

export function entityIdEdit(
  text: string,
  offset: number,
  { area, path }: EntityFile,
  fresh: () => string | undefined,
) {
  if (/(?:^|\/)secrets\.ya?ml$/i.test(path)) return;
  const start = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
  const line = text.slice(start).split(/\r?\n/, 1)[0];
  const match =
    /^( *(?:- +)?)(unique_id|id|name|default_entity_id):(?= |$)/.exec(line);
  if (!match || / #/.test(line.slice(0, offset - start + 1))) return;
  const at = start + match[1].length;
  const field = match[2];
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length) return;
  let edit: { offset: number; text: string } | undefined;
  visit(doc, {
    Pair(_, pair, parents) {
      if (!isScalar(pair.key) || pair.key.range?.[0] !== at || pair.key.tag)
        return;
      const row = parents.at(-1);
      if (
        !isMap(row) ||
        parents.some(
          (parent) =>
            (isMap(parent) || isSeq(parent)) &&
            (parent.flow ||
              parent.tag ||
              parent.anchor ||
              (isMap(parent) && parent.has("<<"))),
        )
      )
        return visit.BREAK;
      const empty = field === "id" || field === "unique_id";
      const blank = empty
        ? /^( *)(["']?)\2(?: +#.*| *)$/.exec(line.slice(match[0].length))
        : undefined;
      if (
        empty &&
        (!blank ||
          !isScalar(pair.value) ||
          pair.value.tag ||
          pair.value.anchor ||
          (pair.value.value !== "" && pair.value.value !== null))
      )
        return visit.BREAK;
      const id = fresh();
      if (!id) return visit.BREAK;
      const quote = blank?.[2];
      const insert = blank
        ? start + match[0].length + blank[1].length + blank[2].length
        : at;
      const newline = text.includes("\r\n") ? "\r\n" : "\n";
      for (const key of ["unique_id", "id"]) {
        if (empty ? key !== field : row.has(key)) continue;
        if (key === "id" && field === "default_entity_id") continue;
        const value = empty
          ? quote || blank?.[1]
            ? id
            : " " + id
          : key + ": " + id + newline + " ".repeat(match[1].length);
        // The same readers that power F12 must recognize the new ID at
        // this exact location, including any template block prefix.
        const next = text.slice(0, insert) + value + text.slice(insert);
        const probe = { version: 1, getText: () => next };
        const definitions =
          key === "id"
            ? sceneDefinitions(probe, area, path)
            : templateDefinitions(probe, area);
        const expected = insert + value.indexOf(id) - (quote ? 1 : 0);
        if (
          definitions.some(
            (item) =>
              item.start === expected &&
              (item.uniqueId === id || item.uniqueId.endsWith("-" + id)),
          )
        ) {
          edit = { offset: insert, text: value };
          break;
        }
      }
      return visit.BREAK;
    },
  });
  return edit;
}
