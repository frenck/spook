import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  structureCatalog,
  structureSuggestions,
} from "../../../src/editor/completion/structure.ts";
import { structurePosition } from "../../../src/editor/completion/structure-position.ts";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const response = {
  automation: ["alias", "triggers", "conditions", "actions", "mode"],
  script: ["alias", "sequence", "fields", "mode"],
  actions: {
    action: ["alias", "target", "data", "response_variable"],
    choose: ["alias", "default"],
    if: ["alias", "then", "else"],
    repeat: ["alias"],
    custom: ["alias", "custom_option"],
  },
  repeat: ["count", "for_each", "until", "while", "sequence"],
  choose: ["conditions", "sequence"],
  modes: ["queued", "single"],
};
const catalog = structureCatalog(response);
function items(source: string, kind: DocumentKind = "automation") {
  const pos = structurePosition(
    source.replace("⌖", ""),
    source.indexOf("⌖"),
    kind,
  );
  assert.ok(pos, source);
  return structureSuggestions(catalog, kind, pos);
}
function keys(source: string, kind: DocumentKind = "automation") {
  return items(source, kind).map((item) => item.key);
}

test("root and action suggestions follow this home's keys without duplicating legacy forms", () => {
  assert.deepEqual(keys("trigger: []\naction: []\n⌖"), [
    "alias",
    "conditions",
    "mode",
  ]);
  assert.deepEqual(keys("alias: Test\n⌖", "script"), [
    "sequence",
    "fields",
    "mode",
  ]);
  assert.deepEqual(keys("mode: 'q⌖'"), ["queued", "single"]);
  assert.deepEqual(keys("actions:\n  - custom: x\n    ⌖"), [
    "alias",
    "custom_option",
  ]);
  assert.deepEqual(
    keys("actions:\n  - service: light.turn_on\n    data: {}\n    ⌖"),
    ["alias", "target", "response_variable"],
  );
  assert.deepEqual(keys("actions:\n  - then: []\n    ⌖"), ["if"]);
});

test("snippets preserve nested indentation and tab between required slots", () => {
  const prefix = "sequence:\n  - parallel:\n      - ";
  const options = items(prefix + "⌖", "script");
  function expand(key: string, first: string) {
    const snippet = options.find((item) => item.key === key)!.snippet;
    return parse(
      prefix + snippet.replace("$1", first).replace("$0", "delay: 5"),
    ).sequence[0].parallel[0];
  }
  assert.deepEqual(expand("choose", "state"), {
    choose: [
      { conditions: [{ condition: "state" }], sequence: [{ delay: 5 }] },
    ],
  });
  assert.deepEqual(expand("if", "state"), {
    if: [{ condition: "state" }],
    then: [{ delay: 5 }],
  });
  assert.deepEqual(expand("repeat", "count: 2"), {
    repeat: { count: 2, sequence: [{ delay: 5 }] },
  });
  assert.deepEqual(keys("actions:\n  - repeat:\n      while: []\n      ⌖"), [
    "sequence",
  ]);
});

test("existing colons, values and comments never move into a generated block", () => {
  const snippet = (line: string) =>
    items("actions:\n  - " + line).find((item) => item.key === "choose")!
      .snippet;
  assert.equal(snippet("ch⌖: [] # leave this"), "choose");
  assert.equal(snippet("ch⌖ # leave this"), "choose: $0");
});

test("negotiate and share the catalog per home without accepting snippet syntax", async () => {
  let calls = 0;
  const client = {
    async request<T>(type: string) {
      calls++;
      assert.equal(type, "spook/editor/structure");
      return {
        ...response,
        automation: ["alias", "alias", "$1", "bad: name", "x\ny"],
      } as T;
    },
  };
  assert.equal(await homeData(client).structure(), undefined);
  assert.equal(calls, 0);
  const data = homeData(client, ["yaml.structure"]);
  const [catalog, again] = await Promise.all([
    data.structure(),
    data.structure(),
  ]);
  assert.equal(catalog, again);
  assert.deepEqual(catalog?.automation, ["alias"]);
  assert.equal(calls, 1);
});

test("script field metadata, selector types and their settings have separate vocabularies", () => {
  const catalog = structureCatalog({
    ...response,
    field: ["name", "required", "selector"],
    selectors: { number: ["mode", "min", "max"], boolean: ["read_only"] },
  });
  const items = (source: string) => {
    const position = structurePosition(source, source.length, "script");
    assert.ok(position);
    return structureSuggestions(catalog, "script", position);
  };
  const field = "fields:\n  brightness:\n    ";
  assert.deepEqual(
    items(field).map((item) => item.key),
    ["name", "required", "selector"],
  );
  const selector = field + "selector:\n      ";
  assert.deepEqual(
    items(selector).map((item) => item.snippet),
    ["number:\n        $0", "boolean: {}$0"],
  );
  assert.deepEqual(
    items(selector + "number:\n        min: 0\n        ").map(
      (item) => item.key,
    ),
    ["mode", "max"],
  );
  assert.deepEqual(items(selector + "number: {}\n      "), []);
});
