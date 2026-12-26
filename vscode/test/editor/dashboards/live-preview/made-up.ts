// Made up dashboards, and made up changes to them. What comes out is judged by
// somebody else: the same change on what a loader makes of the YAML has to give
// what the loader makes of the new YAML. Nothing in here uses the code under
// test for that.
import { isMap, isScalar, parseDocument, visit } from "yaml";

type Random = (below: number) => number;

// The same numbers every time, for the same seed.
export function randomFrom(seed: number): Random {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

// A piece of made up YAML. Every comment has its own number, so one that goes
// missing has a name.
type Made = {
  // As it is written, for one without fields or items.
  text?: string;
  // More lines, below the sign for that.
  lines?: string[];
  fields?: { key: string; value: Made; above?: string; behind?: string }[];
  items?: Item[];
  flow?: boolean;
  // An anchor, or a tag.
  before?: string;
};
type Item = { value: Made; above: string[]; loose?: string };

const inFlow = ({ text, fields, items, before }: Made): string =>
  (before ? before + " " : "") +
  (fields
    ? `{${fields.map(({ key, value }) => `${key}: ${inFlow(value)}`).join(", ")}}`
    : items
      ? `[${items.map(({ value }) => inFlow(value)).join(", ")}]`
      : text);

function written(made: Made, style: { list: number; gap: number }): string[] {
  const { fields, items, lines, flow } = made;
  if (
    flow ||
    (!fields && !items && !lines) ||
    !(fields ?? items ?? lines)!.length
  )
    return [inFlow(made)];
  if (lines) return [made.text!, ...lines.map((line) => line && `  ${line}`)];
  if (items)
    return items.flatMap(({ value, above, loose }, index) => {
      const [first, ...rest] = written(value, style);
      const indent = value.lines ? "" : " ".repeat(1 + style.gap);
      return [
        ...(loose && index ? ["", loose, ""] : []),
        ...above,
        "-" + " ".repeat(style.gap) + first,
        ...rest.map((line) => line && indent + line),
      ];
    });
  return fields!.flatMap(({ key, value, above, behind }) => {
    const all = written(value, style);
    const isBlock = !value.flow && !!(value.fields ?? value.items)?.length;
    const tail = behind ? ` ${behind}` : "";
    const head = isBlock
      ? [`${key}:${value.before ? ` ${value.before}` : ""}${tail}`]
      : [`${key}: ${all[0]}${tail}`];
    const indent = " ".repeat(value.items ? style.list : isBlock ? 2 : 0);
    const rest = (isBlock ? all : all.slice(1)).map(
      (line) => line && indent + line,
    );
    return [...(above ? [above] : []), ...head, ...rest];
  });
}

export type MadeUp = {
  text: string;
  // Whether somebody said yes to everything that waits.
  allowed: boolean;
};

export function madeUpDashboard(random: Random): MadeUp {
  let count = 0;
  const chance = (percent: number) => random(100) < percent;
  const pick = <Value>(values: readonly Value[]) =>
    values[random(values.length)];
  const comment = () => `# note ${++count}`;
  const anchors: string[] = [];

  const plain = (text: string): Made => ({ text });
  const word = (): Made =>
    plain(
      pick([
        `word${random(4)}`,
        `"quoted ${random(4)}"`,
        `'it''s ${random(4)}'`,
        `"on"`,
        `${random(90)}`,
        "true",
        `"# no comment"`,
        `"12:30"`,
        `!!str ${random(9)}`,
      ]),
    );
  const field = (key: string, value: Made) => ({
    key,
    value,
    ...(chance(8) && { above: comment() }),
    ...(chance(15) && { behind: comment() }),
  });

  const longer = (): Made => ({
    text:
      pick(["|", "|-", "|+", ">", ">-"]) + (chance(20) ? ` ${comment()}` : ""),
    lines: [
      "# A title",
      ...(chance(40) ? ["", "More  words"] : []),
      `End ${random(3)}`,
    ],
  });

  function card(depth = 0): Made {
    const kind = random(20);
    if (kind === 0) return plain(`!include card${random(3)}.yaml`);
    if (kind === 1 && anchors.length) return plain(`*${pick(anchors)}`);

    const fields = [
      field("type", plain(pick(["tile", "clock", "custom:x", "map"]))),
    ];
    if (kind === 2 && anchors.length)
      fields.unshift({ key: "<<", value: plain(`*${pick(anchors)}`) });
    if (chance(60))
      fields.push(
        field(
          "entity",
          plain(pick([`light.l${random(5)}`, `'light.l${random(5)}'`])),
        ),
      );
    if (kind === 3)
      fields.push(field("name", plain(`!secret name${random(3)}`)));
    if (kind === 4)
      fields.push(field("options", plain(`!include options${random(3)}.yaml`)));
    if (kind === 5)
      fields.push(
        field("image", plain(`"https://x.example/${random(3)}.png"`)),
      );
    if (kind === 6) fields.push(field("content", longer()));
    if (kind === 7 && depth < 2)
      fields.push(
        field(
          "cards",
          list(() => card(depth + 1), 3),
        ),
      );
    if (kind === 8)
      fields.push(
        field("tap_action", {
          fields: [field("action", word()), field("more", word())],
        }),
      );
    if (kind === 9) fields.push(field("entities", list(word, 4)));
    if (chance(25)) fields.push(field("label", word()));

    const made: Made = { fields };
    if (chance(8)) {
      made.flow = true;
      for (const each of fields) {
        delete each.above;
        delete each.behind;
        if (each.value.lines) each.value = word();
        if (each.value.items) each.value = { items: [], flow: true };
        if (each.value.fields) each.value = word();
      }
    }
    if (chance(6)) {
      made.before = `&a${++count}`;
      anchors.push(`a${count}`);
    }
    return made;
  }

  function list(make: () => Made, most: number): Made {
    const items: Item[] = [];
    for (let left = random(most + 1); left > 0; left--) {
      // Something that looks the same, with or without another comment.
      const again = items.length && chance(15) ? pick(items).value : undefined;
      const value =
        again && !JSON.stringify(again).includes('"before"')
          ? (JSON.parse(
              JSON.stringify(again).replace(/# note \d+/g, comment),
            ) as Made)
          : make();
      items.push({
        value,
        above: chance(20) ? [comment()] : [],
        ...(chance(8) && { loose: comment() }),
      });
    }
    const canFlow = items.every(
      ({ value }) => value.text !== undefined && !value.lines,
    );
    if (!items.length || (canFlow && chance(40))) {
      for (const item of items) item.above = [];
      return {
        items: items.map(({ value }) => ({ value, above: [] })),
        flow: true,
      };
    }
    // An anchor in front of a mapping needs a line, or brackets.
    for (const { value } of items)
      if (value.before && !value.flow && value.fields) {
        const { before } = value;
        delete value.before;
        value.fields = value.fields.filter(
          ({ value }) => value.text && !value.lines,
        );
        for (const each of value.fields) {
          delete each.above;
          delete each.behind;
        }
        value.flow = true;
        value.before = before;
      }
    return { items };
  }

  const section = (): Made => ({
    fields: [
      field("type", plain("grid")),
      ...(chance(30) ? [field("title", plain(`Section ${random(3)}`))] : []),
      ...(chance(90) ? [field("cards", list(card, 4))] : []),
    ],
  });
  const view = (): Made => {
    if (chance(4)) return plain(`!include view${random(3)}.yaml`);
    const fields = [field("title", plain(`View ${random(3)}`))];
    if (chance(25))
      fields.push(field("background", plain(`!include back${random(3)}.yaml`)));
    if (chance(20)) fields.push(field("icon", word()));
    if (chance(20))
      fields.push(field("header", { fields: [field("card", card())] }));
    if (chance(20))
      fields.push(
        field(
          "badges",
          list(() => (chance(50) ? plain(`sun.s${random(3)}`) : card(2)), 3),
        ),
      );
    fields.push(
      chance(40)
        ? field("sections", list(section, 3))
        : field("cards", list(card, 5)),
    );
    return { fields };
  };

  const views = list(view, 3);
  const root: Made = {
    fields: [
      ...(chance(60) ? [field("title", word())] : []),
      field("views", views),
      ...(chance(20) ? [field("more", longer())] : []),
    ],
  };
  let text = written(root, {
    list: pick([0, 2]),
    gap: pick([1, 1, 1, 3]),
  }).join("\n");
  if (chance(30)) text = `${comment()}\n\n${text}`;
  if (chance(10)) text = "\n" + text;
  if (chance(75)) text += "\n";
  if (text.endsWith("\n") && chance(10)) text += `${comment()}\n`;
  if (chance(20)) text = text.replaceAll("\n", "\r\n");
  return { text, allowed: !chance(30) };
}

type Path = (string | number)[];

// One thing that somebody does on the page.
export type Step =
  | { do: "delete"; list: Path; index: number }
  | { do: "copy"; list: Path; index: number; to: Path; at: number }
  | {
      do: "move";
      list: Path;
      index: number;
      to: Path;
      at: number;
      also?: Record<string, unknown>;
    }
  | { do: "add"; list: Path; at: number; value: unknown }
  | { do: "set"; path: Path; key: string; value: unknown }
  | { do: "unset"; path: Path; key: string };

export const at = (value: any, path: Path) =>
  path.reduce((found, step) => found?.[step], value);

const copyOf = <Value>(value: Value): Value =>
  value === undefined ? value : JSON.parse(JSON.stringify(value));

// Does it, to what the page has or to what a loader made of the YAML. Throws
// when there is nothing to do it to.
export function take(config: any, step: Step) {
  const result = copyOf(config);
  const listAt = (path: Path) => {
    const list = at(result, path);
    if (!Array.isArray(list)) throw new Error(`No list at ${path.join()}`);
    return list;
  };
  switch (step.do) {
    case "delete":
      listAt(step.list).splice(step.index, 1);
      break;
    case "copy":
      listAt(step.to).splice(step.at, 0, copyOf(listAt(step.list)[step.index]));
      break;
    case "move": {
      const to = listAt(step.to);
      const [item] = listAt(step.list).splice(step.index, 1);
      to.splice(step.at, 0, step.also ? { ...item, ...step.also } : item);
      break;
    }
    case "add":
      listAt(step.list).splice(step.at, 0, copyOf(step.value));
      break;
    case "set":
      at(result, step.path)[step.key] = copyOf(step.value);
      break;
    case "unset":
      delete at(result, step.path)[step.key];
  }
  return result;
}

export function madeUpStep(random: Random, config: any): Step | undefined {
  const pick = <Value>(values: readonly Value[]) =>
    values[random(values.length)];
  const lists: { path: Path; kind: string }[] = [];
  const items: Path[] = [[]];
  (function look(value: any, path: Path) {
    if (Array.isArray(value)) {
      if (
        ["views", "cards", "badges", "sections"].includes(String(path.at(-1)))
      )
        lists.push({ path, kind: String(path.at(-1)) });
      value.forEach((item, index) => {
        if (item && typeof item === "object" && !Array.isArray(item))
          items.push([...path, index]);
        look(item, [...path, index]);
      });
    } else if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value))
        look(child, [...path, key]);
  })(config, []);

  const from = pick(lists.filter(({ path }) => at(config, path).length));
  const value = pick<unknown>([
    `Made ${random(9)}`,
    "on",
    "One\nTwo\n",
    "Three\n\nFour",
    "\n",
    "a\u2028b",
    "x\u0085",
    " space ",
    "#",
    "- a",
    "",
    12,
    1.5,
    false,
    null,
    [],
    {},
    ["a", { b: 1 }],
    "it's",
  ]);
  const key = pick(["title", "label", "entity", "name", "content", "icon"]);
  const kind = random(8);
  if (kind >= 6) {
    const path = pick(items);
    const keys = Object.keys(at(config, path));
    return random(3)
      ? {
          do: "set",
          path,
          key: random(2)
            ? key
            : (pick(
                keys.filter(
                  (name) => typeof at(config, path)[name] !== "object",
                ),
              ) ?? key),
          value,
        }
      : keys.length > 1
        ? { do: "unset", path, key: pick(keys) }
        : undefined;
  }
  if (kind === 5) {
    const list = pick(lists);
    if (!list) return;
    const { length } = at(config, list.path);
    return {
      do: "add",
      list: list.path,
      at: random(length + 1),
      value: { type: "markdown", content: value },
    };
  }
  if (!from) return;
  const index = random(at(config, from.path).length);
  if (kind === 0) return { do: "delete", list: from.path, index };

  // Not into itself.
  const self = [...from.path, index].join();
  const to = pick(
    lists.filter(
      ({ path, kind }) =>
        kind === from.kind && !`${path.join()},`.startsWith(`${self},`),
    ),
  );
  if (!to) return;
  const same = to.path.join() === from.path.join();
  const { length } = at(config, to.path);
  if (kind === 1) {
    // Right before itself or right behind it looks the same on the page.
    const place = random(length + 1);
    const isBefore = same && place === index;
    return {
      do: "copy",
      list: from.path,
      index,
      to: to.path,
      at: isBefore ? place + 1 : place,
    };
  }
  // A list that comes after it in the same one is somewhere else afterwards.
  if (!same && to.path.join().startsWith(from.path.join())) return;
  const item = at(config, from.path)[index];
  const canChange = item && typeof item === "object" && kind === 4 && !same;
  return {
    do: "move",
    list: from.path,
    index,
    to: to.path,
    at: random(length + (same ? 0 : 1)),
    ...(canChange && { also: { label: "Moved" } }),
  };
}

// What Home Assistant's page makes of a dashboard before it shows it.
export function asShown(config: any): any {
  const result = copyOf(config);
  const badge = (item: any) =>
    typeof item === "string"
      ? { type: "entity", entity: item, show_name: true }
      : item && !item.type
        ? { type: "entity", ...item }
        : item;
  for (const view of Array.isArray(result?.views) ? result.views : []) {
    if (Array.isArray(view?.badges)) view.badges = view.badges.map(badge);
    for (const section of Array.isArray(view?.sections) ? view.sections : []) {
      if (!section?.title) continue;
      const { title } = section;
      delete section.title;
      section.cards = [
        { type: "heading", heading: title },
        ...(section.cards ?? []),
      ];
    }
  }
  return result;
}

// Stands in for the loader of Home Assistant. A tag becomes something that no
// text can be, so one that got lost shows.
export function loaded(text: string): unknown {
  const tag = (name: string) => ({
    tag: name,
    resolve: (value: string) => ({ [name]: value }),
  });
  const doc = parseDocument(text, {
    version: "1.1",
    logLevel: "error",
    customTags: (tags) =>
      [...tags, tag("!include"), tag("!secret")] as typeof tags,
  });
  if (doc.errors.length) throw doc.errors[0];

  // Every anchor once, and before what uses it.
  const names = [...text.matchAll(/(?<=[\s[])&(a\d+)/g)].map(
    ([, name]) => name,
  );
  if (new Set(names).size < names.length)
    throw new Error("An anchor is there twice");
  if (!isMap(doc.contents)) throw new Error("Not a mapping");
  if (doc.contents.items.some(({ key }) => !isScalar(key)))
    throw new Error("Not a name");

  // Home Assistant does not make up a line break at the end of a file.
  if (!text.endsWith("\n"))
    visit(doc, {
      Scalar(_key, node) {
        const isLast = node.range![2] >= text.length;
        if (isLast && node.type?.startsWith("BLOCK_"))
          node.value = String(node.value).replace(/\n$/, "");
      },
    });
  return doc.toJS({ maxAliasCount: -1 });
}

export const notesIn = (text: string) =>
  [...text.matchAll(/# note \d+(?=\r?$)/gm)].map(([note]) => note);
