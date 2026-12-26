import { isMap, isScalar, isSeq, LineCounter, type YAMLMap } from "yaml";

import { countText, t } from "../../../i18n.ts";
import { parseYaml } from "../../yaml/parse.ts";
import { phraseToken } from "./phrase-token.ts";

export type PhraseDeclaration = {
  kind: "rule" | "list";
  name: string;
  detail: string;
  line: number;
  column: number;
  length: number;
};

function vocabulary(map: YAMLMap, lines: LineCounter) {
  const result: PhraseDeclaration[] = [];
  for (const [key, kind] of [
    ["lists", "list"],
    ["expansion_rules", "rule"],
  ] as const) {
    const table = map.get(key, true);
    if (!isMap(table) || table.tag) continue;
    for (const { key: name, value } of table.items) {
      if (
        !isScalar(name) ||
        !name.range ||
        name.tag ||
        typeof name.value !== "string" ||
        !/^[\p{L}\p{M}\p{N}_-]+$/u.test(name.value)
      )
        continue;
      const quoted =
        name.type === "QUOTE_SINGLE" || name.type === "QUOTE_DOUBLE";
      const { line, col } = lines.linePos(name.range[0]);
      const length = name.range[1] - name.range[0] - (quoted ? 2 : 0);
      if (length !== name.value.length) continue;
      let detail = kind === "rule" ? t("Expansion rule") : t("Slot list");
      if (kind === "list" && isMap(value)) {
        const values = value.get("values", true);
        if (isSeq(values))
          detail +=
            " · " + countText(values.items.length, "{0} value", "{0} values");
        else if (value.get("wildcard") === true)
          detail += " · " + t("Free text");
        else if (value.has("range")) detail += " · " + t("Number range");
      }
      result.push({
        kind,
        name: name.value,
        detail,
        line: line - 1,
        column: col - 1 + (quoted ? 1 : 0),
        length,
      });
    }
  }
  return result;
}

function read(text: string) {
  const lines = new LineCounter();
  const doc = parseYaml(text, { lineCounter: lines });
  if (!doc.errors.length && isMap(doc.contents) && !doc.contents.tag)
    return { root: doc.contents, lines };
}

export function phraseDeclarations(text: string): PhraseDeclaration[] {
  const parsed = read(text);
  return parsed ? vocabulary(parsed.root, parsed.lines) : [];
}

// Only spoken input is a sentence. Output values, context and metadata can
// contain arbitrary strings that look like references.
function* phrases(scope: YAMLMap, group: boolean) {
  if (group) {
    const sentences = scope.get("sentences", true);
    if (isSeq(sentences)) yield* sentences.items;
  }
  const rules = scope.get("expansion_rules", true);
  if (isMap(rules)) for (const row of rules.items) yield row.value;
  const lists = scope.get("lists", true);
  if (!isMap(lists)) return;
  for (const { value } of lists.items) {
    if (!isMap(value)) continue;
    const values = value.get("values", true);
    if (isSeq(values))
      for (const row of values.items)
        yield isMap(row) ? row.get("in", true) : row;
  }
}

function* scopes(root: YAMLMap) {
  yield root;
  const intents = root.get("intents", true);
  if (!isMap(intents)) return;
  for (const { value } of intents.items) {
    if (!isMap(value)) continue;
    const groups = value.get("data", true);
    if (isSeq(groups))
      for (const group of groups.items)
        if (isMap(group) && !group.tag) yield group;
  }
}

export function phraseContext(text: string, offset: number) {
  const parsed = read(text);
  if (!parsed) return;
  const { root, lines } = parsed;
  for (const scope of scopes(root))
    for (const value of phrases(scope, scope !== root)) {
      if (
        !isScalar(value) ||
        value.tag ||
        !value.range ||
        typeof value.value !== "string"
      )
        continue;
      const quoted =
        value.type === "QUOTE_SINGLE" || value.type === "QUOTE_DOUBLE";
      const start = value.range[0] + (quoted ? 1 : 0);
      const end = value.range[1] - (quoted ? 1 : 0);
      if (offset < start || offset > end) continue;
      // Each pair of backslashes in a double-quoted scalar becomes one.
      // Pad on the left so the resulting name still has its YAML offsets.
      let raw = text.slice(start, end);
      if (value.type === "QUOTE_DOUBLE")
        raw = raw.replace(/(?:\\\\)+/g, (run) =>
          "\\".repeat(run.length / 2).padStart(run.length),
        );
      const token = phraseToken(raw, offset - start);
      if (!token) return;
      return {
        ...token,
        start: start + token.start,
        end: start + token.end,
        global: vocabulary(root, lines),
        local: scope === root ? [] : vocabulary(scope, lines),
      };
    }
}

// The lists and rules one file under custom_sentences declares.
export type VocabularyFile = {
  path: string;
  declarations: PhraseDeclaration[];
};
type Option = {
  name: string;
  detail: string;
  sources: (PhraseDeclaration & { path: string })[];
};

const runtime = {
  name: t("Names and aliases of exposed entities"),
  area: t("Area names and aliases"),
  floor: t("Floor names and aliases"),
};

// Merged files may each contribute values. Assist then supplies runtime
// lists, followed by overrides scoped to the current data group.
export function phraseOptions(
  context: NonNullable<ReturnType<typeof phraseContext>>,
  path: string,
  siblings: VocabularyFile[],
) {
  const options = new Map<string, Option>();
  for (const file of [{ path, declarations: context.global }, ...siblings]) {
    for (const entry of file.declarations) {
      if (entry.kind !== context.kind) continue;
      const source = { ...entry, path: file.path };
      const found = options.get(entry.name);
      if (found) {
        found.sources.push(source);
        found.detail =
          (entry.kind === "list" ? t("Slot list") : t("Expansion rule")) +
          " · " +
          t("{0} definitions", found.sources.length);
      } else
        options.set(entry.name, {
          name: entry.name,
          detail: entry.detail + " · " + t("Shared"),
          sources: [source],
        });
    }
  }
  if (context.kind === "list")
    for (const [name, detail] of Object.entries(runtime))
      options.set(name, {
        name,
        detail: detail + " · " + t("Provided by Home Assistant"),
        sources: [],
      });
  for (const entry of context.local)
    if (entry.kind === context.kind)
      options.set(entry.name, {
        name: entry.name,
        detail: entry.detail + " · " + t("This intent group"),
        sources: [{ ...entry, path }],
      });
  return options;
}
