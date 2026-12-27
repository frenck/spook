import assert from "node:assert/strict";
import test from "node:test";

import { automationsWithoutId } from "../../../../src/editor/configuration/ids/missing.ts";
import { ownPlace } from "../../../../src/editor/configuration/ids/places.ts";
import { provenPlaces } from "../../../../src/editor/configuration/ids/proof.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import { fakeDocument } from "../../../document.ts";

const blueprints: Record<string, string> = {
  "plain.yaml": "alias: Hall",
  "input.yaml": "id: !input my_id",
  "merge.yaml": "<<: *base",
};

function missing(source: string, area?: string) {
  const doc = fakeDocument(source);
  const found = automationsWithoutId(doc, {
    path: "a.yaml",
    data: {
      area: () => area,
      domain: () => area,
      async readBlueprint(path) {
        const own = blueprints[path.replace("blueprints/automation/", "")];
        return own && "blueprint: {name: a, domain: automation}\n" + own;
      },
    },
  });
  return { doc, found };
}

// What the fix makes of the first automation without an ID.
async function fixed(source: string, area?: string) {
  const { doc, found } = missing(source, area);
  const [first] = await found;
  const place = first && ownPlace(doc, first.owner, "new");
  const [proven] = place ? provenPlaces(doc, [place]) : [];
  return proven && applyEdits(source, [proven.edit]);
}

test("find every automation without an ID", async () => {
  for (const [source, area, result] of [
    ["- alias: Hall", "automation", "- id: new\n  alias: Hall"],
    ["- alias: Hall\n  id:", "automation", "- alias: Hall\n  id: new"],
    ["- alias: Hall\n  id: ''", "automation", undefined],
    ["alias: Hall", "automation", "id: new\nalias: Hall"],
    [
      "automation hall:\n  - use_blueprint:\n      path: plain.yaml",
      "package",
      "automation hall:\n  - id: new\n    use_blueprint:\n      path: plain.yaml",
    ],
  ] as const)
    assert.equal(await fixed(source, area), result, source);
});

test("only an automation in the configuration needs an ID", async () => {
  for (const [source, area] of [
    ["- alias: Hall\n  id: hall", "automation"],
    ["- <<: *hall\n  alias: Hall", "automation"],
    ["- platform: template", "automation"],
    ["- ", "automation"],
    ["- name: Movie", "scene"],
    ["- sensor:\n    - name: Hall", "template"],
    ["hall:\n  sequence: []", "script"],
    ["blueprint:\n  domain: automation\ntriggers: []", undefined],
    ["- alias: Hall", undefined],
  ] as const)
    assert.deepEqual(await missing(source, area).found, [], source);
});

test("a blueprint can have the ID, so leave that alone unless it has none", async () => {
  for (const [path, count] of [
    ["plain.yaml", 1],
    ["input.yaml", 0],
    ["merge.yaml", 0],
    ["gone.yaml", 0],
    ["!input path", 0],
  ] as const) {
    const source = `- use_blueprint:\n    path: ${path}\n    input: {my_id: hall}`;
    const { found } = missing(source, "automation");
    assert.equal((await found).length, count, path);
  }
});

test("tell about an automation that no single line can fix", async () => {
  for (const source of [
    "- {alias: Hall}",
    '- {"alias": Hall}',
    "- &a\n  alias: b",
    "- &a\n  alias: b\n  id:",
  ]) {
    assert.equal((await missing(source, "automation").found).length, 1, source);
    assert.equal(await fixed(source, "automation"), undefined, source);
  }
});
