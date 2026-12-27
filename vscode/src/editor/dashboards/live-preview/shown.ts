import { isMap, isNode, isScalar, type Node, type YAMLMap } from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { lineStart } from "../../yaml/lines.ts";
import { parseYaml, type YamlDocument } from "../../yaml/parse.ts";
import { comesFromElsewhere, isTagged, NodeValues } from "./node-values.ts";
import { originsIn, type OutsideAccess } from "./outside.ts";
import {
  absent,
  isStandIn,
  type Part,
  PartReader,
  type Reader,
  type Trust,
} from "./part-reader.ts";

export type ShownDashboard = {
  root: Part & { value: Record<string, unknown> };
  doc: YamlDocument;
  // Something waits for a yes before it is shown.
  held: boolean;
  // Some of that is no card, so there is nothing in its place to say so.
  hidden: boolean;
  // Something new in here can put an address together, like a template.
  unsure: boolean;
  // What makes a card do more than show it, by where it is.
  found: ReadonlyMap<string, OutsideAccess>;
  // Everything a piece of YAML says, also what the page does not get to see.
  // Not how it is written: the same with other quotes means the same.
  meaning: (node: unknown) => string;
};

type Options = {
  // Home Assistant reads a file itself, with other rules for plain words.
  file: boolean;
  // What runs in the home already. Without it, everything is fine to show.
  trusted?: Trust;
};

// What the dashboards that the home has now make their cards do.
export function trustIn(saved: readonly string[]): Trust {
  const found = new Map<string, OutsideAccess>();
  for (const text of saved)
    try {
      for (const [key, one] of readShown(text, { file: false }).found)
        found.set(key, one);
    } catch {
      // It has a mistake in it, so nothing of it runs.
    }
  const texts = [...found.values()].filter(({ waits }) => waits);
  return {
    has: (key) => found.has(key),
    origins: [...new Set(texts.flatMap(({ text }) => originsIn(text)))],
  };
}

export function readShown(text: string, options: Options): ShownDashboard {
  const doc = parseYaml(text, { keepSourceTokens: true });
  const problem =
    doc.errors.length ||
    doc.warnings.some(({ code }) => code !== "TAG_RESOLVE_FAILED");
  // Problems in VS Code says where it is. Here it is enough that there is one.
  if (problem || !isMap(doc.contents)) throw new Error("Not a dashboard");

  const values = new NodeValues(text, doc, options.file);
  const reader = new PartReader(values, options.trusted);

  function card(node: Node): Part | typeof absent {
    if (isTagged(node)) return reader.standIn(node, "include");
    if (comesFromElsewhere(node))
      return { value: values.plain(node), node, fixed: true, whole: true };
    if (!isMap(node)) return reader.data(node);

    const inner = { cards: reader.parts(card), card };
    // Half a card would show an error that is not there after saving.
    const elsewhere = node.items
      .filter(
        ({ key }) =>
          !(isScalar(key) && Object.hasOwn(inner, String(key.value))),
      )
      .map(({ value }) => (isNode(value) ? reader.missing(value) : undefined))
      .find(Boolean);
    if (elsewhere)
      return reader.standIn(node, "include", values.written(elsewhere));
    return { ...reader.map(node, inner), whole: true };
  }

  const topCard: Reader = (node) => {
    const part = card(node);
    return part !== absent && reader.waits(part)
      ? reader.standIn(node, "held")
      : part;
  };

  const badge: Reader = (node) => {
    const part = topCard(node);
    if (part === absent) return part;
    // The way Home Assistant writes them out itself.
    if (typeof part.value === "string" && part.value)
      part.value = { type: "entity", entity: part.value, show_name: true };
    else if (mapping(part.value) && !part.value.type)
      part.value = { type: "entity", ...part.value };
    return { ...part, whole: true };
  };

  const sectionOf = (part: Part): Part => ({
    ...part,
    value: { type: "grid", cards: [part.value] },
  });

  function section(node: Node): Part | typeof absent {
    if (isTagged(node)) return sectionOf(reader.standIn(node, "include"));
    if (comesFromElsewhere(node)) {
      const part = reader.copied(node, "section");
      return isStandIn(part) ? sectionOf(part) : part;
    }
    if (!isMap(node)) return reader.data(node);

    const part = reader.map(
      node,
      {
        cards: reader.parts(topCard),
        sections: reader.parts(section, sectionOf),
      },
      "section",
    );
    const title = part.fields.get("title");
    if (!title?.value) return { ...part, whole: true };

    // Home Assistant turns the title of a section into a heading card.
    const { title: heading, ...value } = part.value;
    if (value.strategy) return { ...part, value, whole: true };
    const cards: Part = part.fields.get("cards") ?? { value: [], items: [] };
    const made: Part = {
      value: { type: "heading", heading },
      at: title.at,
    };
    const items = [made, ...(cards.items ?? [])];
    const all = { ...cards, items, value: items.map((item) => item.value) };
    return {
      ...part,
      value: { ...value, cards: all.value },
      fields: new Map(part.fields).set("cards", all),
      whole: true,
    };
  }

  const viewOf = (part: Part): Part => ({
    ...part,
    value: {
      title: mapping(part.value) ? part.value.source : "",
      cards: [part.value],
    },
  });

  function view(node: Node): Part | typeof absent {
    if (isTagged(node)) return viewOf(reader.standIn(node, "include"));
    if (comesFromElsewhere(node)) {
      const part = reader.copied(node, "view");
      return isStandIn(part) ? viewOf(part) : part;
    }
    if (!isMap(node)) return reader.data(node);

    // Home Assistant fills in a view with a strategy by itself.
    if (node.has("strategy")) {
      const part = reader.map(node);
      return reader.waits(part, "view")
        ? viewOf(reader.standIn(node, "held"))
        : { ...part, whole: true };
    }
    const around: Reader = (child) =>
      isMap(child) && !isTagged(child) && !comesFromElsewhere(child)
        ? reader.map(
            child,
            { card: topCard, badges: reader.parts(badge) },
            "view",
          )
        : reader.data(child);
    const part = reader.map(
      node,
      {
        cards: reader.parts(topCard),
        badges: reader.parts(badge),
        sections: reader.parts(section, sectionOf),
        header: around,
        footer: around,
      },
      "view",
    );
    return { ...part, whole: true };
  }

  function dashboard(node: YAMLMap): ShownDashboard["root"] {
    if (!node.has("strategy"))
      return reader.map(
        node,
        { views: reader.parts(view, viewOf) },
        "dashboard",
      );
    const part = reader.map(node);
    if (!reader.waits(part, "dashboard")) return part;
    // Without its strategy there is nothing left of it.
    const { value } = viewOf(reader.standIn(node, "held"));
    return { value: { views: [value] }, node, fixed: true };
  }

  const root = dashboard(doc.contents);
  const { held, hidden, unsure, found } = reader;
  return {
    root,
    doc,
    held,
    hidden,
    unsure,
    found,
    meaning: (node) => values.meaning(node),
  };
}

type Path = (string | number)[];

export function partAt(root: Part, path: readonly unknown[]) {
  let part: Part | undefined = root;
  for (const step of path)
    if (typeof step === "number") part = part?.items?.[step];
    else part = typeof step === "string" ? part?.fields?.get(step) : undefined;
  return part;
}

// Where a part is in the text, without the spaces and comments after it.
export function rangeOf(text: string, part: Part) {
  const node =
    part.node ??
    (part.at && "pair" in part.at && isNode(part.at.pair.key)
      ? part.at.pair.key
      : undefined);
  if (!node?.range) return;
  let end = node.range[1];
  while (end > node.range[0] && /\s/.test(text[end - 1])) end--;
  return { start: node.range[0], end };
}

// The innermost view, section, card or badge around the cursor. A line counts
// from its start, so the dash of a card belongs to that card.
export function pathAt(text: string, root: Part, offset: number): Path {
  let first = lineStart(text, offset);
  while (text[first] === " " || text[first] === "\t") first++;
  const at = Math.max(offset, first);

  let found: Path = [];
  function look(part: Part, path: Path) {
    if (part.whole && part.node) {
      const range = rangeOf(text, part);
      let start = range?.start ?? 0;
      if (start - first < 80 && text.slice(first, start).trim() === "-")
        start = first;
      if (!range || at < start || offset > range.end) return;
      found = path;
    }
    part.items?.forEach((item, index) => look(item, [...path, index]));
    part.fields?.forEach((field, key) => look(field, [...path, key]));
  }
  look(root, []);
  return found;
}
