import { describe, expect, it } from "vitest";
import {
  ancestorKeys,
  parentMapping,
  placeAt,
  readLines,
  tokenAt,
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

describe("readLines", () => {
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
