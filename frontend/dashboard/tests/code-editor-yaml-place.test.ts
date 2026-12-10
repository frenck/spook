import { describe, expect, it } from "vitest";
import {
  ancestorKeys,
  mappingAt,
  newYamlCache,
  parentMapping,
  placeAt,
  readLines,
  tokenAt,
  type YamlCache,
  type YamlLine,
} from "../src/code-editor/yaml-place";

// The cursor is where the `‸` is.
const at = (text: string) => {
  const position = text.indexOf("‸");
  return placeAt(text.slice(0, position) + text.slice(position + 1), position);
};

const keys = (place: ReturnType<typeof at>) => [
  ...(place?.mapping.entries.keys() ?? []),
];

describe("placeAt", () => {
  it("reads the value of a key on a list item", () => {
    const place = at("- action: light.tu‸");
    expect(place).toMatchObject({
      kind: "value",
      key: "action",
      typed: "light.tu",
      from: 10,
    });
    expect(place?.mapping.item).toBe(true);
  });

  it("reads an empty value", () => {
    expect(at("- action: ‸")).toMatchObject({ kind: "value", typed: "" });
  });

  it("reads a new key under data, with the keys already there", () => {
    const place = at(
      [
        "actions:",
        "  - action: light.turn_on",
        "    data:",
        "      brightness: 3",
        "      tr‸",
        "      color_name: red",
        "    target:",
        "      entity_id: light.x",
      ].join("\n"),
    );
    expect(place).toMatchObject({ kind: "key", typed: "tr" });
    expect(place?.mapping.parent?.key).toBe("data");
    expect(keys(place).sort()).toEqual(["brightness", "color_name"]);

    const step = parentMapping(place!.lines, place!.mapping);
    expect([...step!.entries.keys()].sort()).toEqual([
      "action",
      "data",
      "target",
    ]);
    expect(step?.parent?.key).toBe("actions");
    expect(ancestorKeys(place!.lines, place!.mapping)).toEqual([
      "data",
      "actions",
    ]);
  });

  it("reads an empty line under data", () => {
    const place = at("- action: light.turn_on\n  data:\n    ‸");
    expect(place).toMatchObject({ kind: "key", typed: "" });
    expect(place?.mapping.parent?.key).toBe("data");
  });

  it("finds the action after the data", () => {
    const place = at("- data:\n    ‸\n  action: light.turn_on");
    const step = parentMapping(place!.lines, place!.mapping);
    expect(step?.entries.get("action")?.value).toBe("light.turn_on");
  });

  it("takes a list on the column of its key", () => {
    const place = at("actions:\n- action: light.turn_on\n  data:\n    ‸");
    const step = parentMapping(place!.lines, place!.mapping);
    expect(step?.parent?.key).toBe("actions");
  });

  it("keeps items of a list apart", () => {
    const place = at(
      "- action: light.turn_on\n  data:\n    brightness: 3\n- data:\n    ‸",
    );
    const step = parentMapping(place!.lines, place!.mapping);
    expect(step?.entries.has("action")).toBe(false);
  });

  it("skips the text of a block scalar", () => {
    const place = at(
      [
        "- action: notify.notify",
        "  data:",
        "    message: |",
        "      title: not a key",
        "    ti‸",
      ].join("\n"),
    );
    expect(keys(place)).toEqual(["message"]);
    expect(at("- data:\n    message: |\n      hel‸")).toBeUndefined();
  });

  it("reads a comment after a key as nothing", () => {
    const place = at("- action: light.turn_on\n  data: # the data\n    ‸");
    expect(place?.mapping.parent?.key).toBe("data");
  });

  it("reads quoted values unquoted", () => {
    const place = at("- action: 'light.turn_on'\n  data:\n    ‸");
    const step = parentMapping(place!.lines, place!.mapping);
    expect(step?.entries.get("action")?.value).toBe("light.turn_on");
  });

  it("reads a # right at the cursor as a comment that needs a space", () => {
    expect(at("- action: ‸# note")).toMatchObject({
      typed: "",
      spaceAfter: true,
    });
    expect(at("- action: li‸ # note")).toMatchObject({ spaceAfter: false });
  });

  it("says when a value needs a space after its colon", () => {
    expect(at("- action:‸")).toMatchObject({
      kind: "value",
      from: 9,
      spaceBefore: true,
    });
    expect(at("- action: ‸")).toMatchObject({ spaceBefore: false });
  });

  it("offers no place where something follows the cursor", () => {
    expect(at("- action: light.‸turn_on")).toBeUndefined();
    expect(at("- action: light.turn_on‸  # comment")).toMatchObject({
      typed: "light.turn_on",
    });
  });

  it("offers no place in a quoted or a flow value", () => {
    expect(at("- action: 'light.‸")).toBeUndefined();
    expect(at("- action: {{ x‸")).toBeUndefined();
    expect(at("- data: {bri‸")).toBeUndefined();
  });

  it("offers no place where the indentation says nothing clear", () => {
    // Deeper than the keys under data, without a key to hang from.
    expect(
      at("- action: light.turn_on\n  data:\n    brightness: 3\n      ‸"),
    ).toBeUndefined();
    // A word after a value of more words.
    expect(at("- data:\n    message: hello\n      world‸")).toBeUndefined();
  });
});

describe("placeAt, where comments, strings and markers hide structure", () => {
  const stepOf = (place: ReturnType<typeof at>) =>
    place && parentMapping(place.lines, place.mapping);

  it("keeps the dash of an item that starts with a comment", () => {
    for (const marker of ["- # the second", "-   # the second"]) {
      const place = at(
        [
          "- # the first",
          "  action: light.turn_on",
          marker,
          "  data:",
          "    ‸",
        ].join("\n"),
      );
      expect(stepOf(place)?.entries.has("action")).toBe(false);
      expect(stepOf(place)?.item).toBe(true);
    }
  });

  it("takes a dash on a line of its own, with the item below it", () => {
    const value = at("actions:\n  -\n    action: light.tu‸");
    expect(value).toMatchObject({ kind: "value", typed: "light.tu" });
    expect(value?.mapping.item).toBe(true);
    expect(value?.mapping.parent?.key).toBe("actions");

    const field = at("-\n  action: light.turn_on\n  data:\n    ‸");
    expect(stepOf(field)?.entries.get("action")?.value).toBe("light.turn_on");
  });

  it("offers no key for a lone dash being typed", () => {
    expect(at("- action: light.turn_on\n  data:\n    -‸")).toBeUndefined();
  });

  it("skips a quoted string over several lines", () => {
    // The second line looks like a key of the step, but is text.
    const place = at(
      [
        "- data:",
        "    message: 'first",
        "  action: light.turn_on'",
        "    ‸",
      ].join("\n"),
    );
    expect(stepOf(place)?.entries.has("action")).toBe(false);
    expect(at('- data:\n    message: "first\n    sec‸')).toBeUndefined();
  });

  it("skips a flow collection over several lines", () => {
    const place = at(
      ["- data:", "    targets: [", "  action: light.turn_on ]", "    ‸"].join(
        "\n",
      ),
    );
    expect(stepOf(place)?.entries.has("action")).toBe(false);
  });

  it("skips a block scalar that has a tag or an anchor", () => {
    const place = at(
      [
        "- action: notify.notify",
        "  data:",
        "    message: !!str |",
        "      title: not a key",
        "    ti‸",
      ].join("\n"),
    );
    expect(keys(place)).toEqual(["message"]);
    expect(
      readLines("a: &text |\n  b: 1\nc: !!str >-\n  d: 2\ne: 3").map(
        (line) => line?.key,
      ),
    ).toEqual(["a", undefined, "c", undefined, "e"]);
  });

  it("reads a quoted value with a # in it to its quote", () => {
    const place = at("- action: 'light.turn_on' # on\n  data:\n    ‸");
    expect(stepOf(place)?.entries.get("action")?.value).toBe("light.turn_on");
    // `'a # b'` is a whole value, the next line no string.
    expect(at("- data:\n    message: 'a # b'\n    ‸")).toBeDefined();
  });

  it("reads a document after a --- on its own", () => {
    const place = at("action: light.turn_on\n---\ndata:\n  ‸");
    expect(place?.mapping.parent?.key).toBe("data");
    expect(stepOf(place)?.entries.has("action")).toBe(false);
    // The first document lends the second nothing.
    const second = at("- action: light.turn_on\n---\n  ‸");
    expect(second?.mapping.parent).toBeUndefined();
    expect(second?.mapping.entries.size).toBe(0);
  });

  it("offers nothing under a key with an anchor or a tag", () => {
    expect(at("- action: light.turn_on\n  data: &d\n    ‸")).toBeUndefined();
    expect(
      at("- action: light.turn_on\n  data: !input d\n    ‸"),
    ).toBeUndefined();
  });

  it("reads quoted keys as the text they hold", () => {
    const place = at(
      [
        "- action: light.turn_on",
        "  data:",
        '    "transition": 2',
        "    'it''s': 3",
        '    "say \\"hi\\"": 4',
        "    ‸",
      ].join("\n"),
    );
    expect(keys(place).sort()).toEqual(["it's", 'say "hi"', "transition"]);
  });

  it("reads every escape of a double quoted key", () => {
    expect(
      readLines('"\\u0074ran\\x73ition": 1\n"\\U0001F47B\\_\\q": 2').map(
        (line) => line?.key,
      ),
    ).toEqual(["transition", "\u{1F47B}\u00a0\\q"]);
  });

  it("reads a fixed number of hex digits in an escape", () => {
    expect(
      readLines('"\\u0064ata": 1\n"\\x61ction": 2\n"\\u00": 3').map(
        (line) => line?.key,
      ),
    ).toEqual(["data", "action", "\\u00"]);
  });

  it("reads a quote in a plain scalar of a flow collection as text", () => {
    for (const flow of [
      "  names: [Bob's light]",
      "  message: {text: don't forget}",
      '  sizes: [12" pizza, 6" sub]',
      "  names: [&label 'x[y']",
      "  names: [!<tag:example.com,2026:name> 'x[y']",
      "  names: [!!str \"x{y\", &a !!str 'b]']",
    ]) {
      const place = at(
        ["variables:", flow, "actions:", "  - action: li‸"].join("\n"),
      );
      expect(place).toMatchObject({ kind: "value", key: "action" });
    }

    // A quoted one, a `]` in it, still goes on to the next line.
    expect(at(["names: ['a]b',", "  ‸"].join("\n"))).toBeUndefined();
  });

  it("hides the lines a plain scalar goes on on", () => {
    const place = at(
      [
        "description: first",
        '  "quoted content',
        "actions:",
        "  - action: li‸",
      ].join("\n"),
    );
    expect(place).toMatchObject({ kind: "value", key: "action" });

    // Deeper than a plain value is more of it, never a key.
    expect(at("- action: light.turn_on\n    bri‸")).toBeUndefined();
    // An anchor or a tag alone holds the mapping below it.
    expect(readLines("data: &d\n  b: 1")[1]?.key).toBe("b");
    expect(readLines("data: &d # shared\n  b: 1")[1]?.key).toBe("b");
    expect(readLines("data: # soon\n  b: 1")[1]?.key).toBe("b");
    // A blank line after a plain value is a place to type.
    expect(at("data:\n  a: 1\n  ‸")?.mapping.parent?.key).toBe("data");
  });
});

describe("tokenAt", () => {
  const text = "- action: light.turn_on\n  data:\n    brightness: 3";

  it("finds a value", () => {
    expect(tokenAt(text, text.indexOf("turn_on"))).toMatchObject({
      kind: "value",
      from: 10,
      to: 23,
    });
  });

  it("finds a key", () => {
    const token = tokenAt(text, text.indexOf("ness"));
    expect(token).toMatchObject({ kind: "key" });
    expect(token?.mapping.parent?.key).toBe("data");
  });

  it("finds nothing between them", () => {
    expect(tokenAt(text, text.indexOf(": 3"))).toBeUndefined();
  });
});

describe("ancestorKeys", () => {
  it("gives up when a mapping around it is not clear", () => {
    const place = at(["outer", "inner:", "  c:", "    ‸"].join("\n"));
    expect(place && ancestorKeys(place.lines, place.mapping)).toBeUndefined();
  });

  it("gives up past fifty mappings deep", () => {
    const text = Array.from(
      { length: 52 },
      (_, level) => `${"  ".repeat(level)}level${level}:`,
    ).join("\n");
    const place = at(`${text}\n${"  ".repeat(52)}‸`);
    expect(place && ancestorKeys(place.lines, place.mapping)).toBeUndefined();

    const shallow = at("a:\n  b:\n    ‸");
    expect(shallow && ancestorKeys(shallow.lines, shallow.mapping)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("readLines", () => {
  it("reads a long run of spaces without a colon quickly", () => {
    const line = `x${" ".repeat(20000)}`;
    const started = performance.now();
    expect(readLines(line)[0]?.key).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(50);

    expect(readLines("a  b   : 1")[0]?.key).toBe("a  b");
    expect(readLines("a b :c: 1")[0]?.key).toBe("a b :c");
  });

  it("keeps a list item that starts with a comment", () => {
    const lines = readLines("- # note\n  a: 1");
    expect(lines[0]).toMatchObject({ dash: 0, key: undefined, value: "" });
  });

  it("leaves out blank lines, comments and block text", () => {
    const lines = readLines("a: 1\n\n# note\nb: >\n  text\nc: 2");
    expect(lines.map((line) => line?.key)).toEqual([
      "a",
      undefined,
      undefined,
      "b",
      undefined,
      "c",
    ]);
  });
});

describe("mappingAt with a cache", () => {
  const texts = {
    // Nested mappings, list items with the same keys, a key written twice,
    // and a second document.
    mixed: [
      "alias: Evening",
      "variables:",
      "  first: 1",
      "  nested:",
      "    inner: a",
      "    other: b",
      "  last: 2",
      "actions:",
      "  - action: light.turn_on",
      "    target:",
      "      entity_id: light.a",
      "    data:",
      "      brightness: 10",
      "  - action: light.turn_off",
      "    target:",
      "      entity_id: light.b",
      "  -",
      "    action: light.toggle",
      "    target: {}",
      "twice:",
      "  same: 1",
      "  between: 2",
      "  same: 3",
      "---",
      "entities:",
      "  light.a:",
      "    state: on",
      "  light.b:",
      "    state: off",
    ],
    // A list in a list on the column of the keys: the walk down takes it,
    // the walk up gives up on it.
    "nested list between": [
      "alias: Example",
      "items:",
      "- - c: 1",
      "entity_id: light.kitchen",
    ],
    "nested list before": [
      "- - c: 1",
      "alias: Example",
      "entity_id: light.kitchen",
    ],
    "nested list after": [
      "alias: Example",
      "entity_id: light.kitchen",
      "- - c: 1",
    ],
    "nested list deeper": [
      "variables:",
      "  alias: Example",
      "  items:",
      "  - - - c: 1",
      "  -   - d: 2",
      "  entity_id: light.kitchen",
      "last: 1",
    ],
  };

  // Each key line, with the lines of its document.
  const keyLines = (text: string) => {
    const found: {
      index: number;
      line: YamlLine;
      lines: (YamlLine | undefined)[];
    }[] = [];
    let lines: (YamlLine | undefined)[] = [];
    for (let index = 0; index < text.split("\n").length; index++) {
      if (!lines[index]) {
        lines = readLines(text, index);
      }
      const line = lines[index];
      if (line?.key !== undefined) {
        found.push({ index, line, lines });
      }
    }
    return found;
  };

  it.each(Object.entries(texts))(
    "reads what it reads without one, for every key, in any order: %s",
    (_, text) => {
      const all = keyLines(text.join("\n"));
      expect(all.length).toBeGreaterThan(2);
      for (const order of [all, [...all].reverse()]) {
        const caches = new Map<object, YamlCache>();
        for (const { index, line, lines } of order) {
          if (!caches.has(lines)) {
            caches.set(lines, newYamlCache());
          }
          const cached = mappingAt(
            lines,
            index,
            line.column,
            line.dash,
            caches.get(lines),
          );
          expect(cached, `line ${index}`).toEqual(
            mappingAt(lines, index, line.column, line.dash),
          );
        }
      }
    },
  );

  it("shares nothing read from a line without a key", () => {
    // The walk up from the key gives up on the stray scalar; the read from
    // the scalar does not, and must not hand its mapping to the key.
    const lines = readLines("light.stray\nentity_id: light.kitchen");
    const cache = newYamlCache();

    mappingAt(lines, 0, lines[0]!.column, lines[0]!.dash, cache);
    expect(mappingAt(lines, 1, 0, -1, cache)).toEqual(
      mappingAt(lines, 1, 0, -1),
    );
  });

  it("holds one mapping for all keys of a long mapping", () => {
    const long = [
      "variables:",
      ...Array.from({ length: 2000 }, (_, n) => `  v_${n}: ${n}`),
    ].join("\n");
    const lines = readLines(long);
    const cache = newYamlCache();

    const mappings = new Set(
      lines
        .slice(1)
        .map((line, at) =>
          mappingAt(lines, at + 1, line!.column, line!.dash, cache),
        ),
    );
    expect(mappings.size).toBe(1);
    expect([...mappings][0]?.entries.size).toBe(2000);
  });
});
