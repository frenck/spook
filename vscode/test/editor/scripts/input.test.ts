import assert from "node:assert/strict";
import test from "node:test";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const action = "script.turn_on";
const scriptEntity = "script.renamed";
const target = "target: {entity_id: script.renamed}";
function position(input: string, destination = target) {
  const draft = `sequence:
  - service: script.turn_on
    ${destination}
    data:
      variables:
        ${input}`;
  return automationPosition(draft.replace("|", ""), draft.indexOf("|"));
}

test("variables reference the selected script, including a field named entity_id", () => {
  for (const destination of [
    target,
    "target:\n      entity_id:\n        - 'script.renamed'",
    "entity_id: script.renamed",
  ]) {
    const field = position("mode: slow\n        ent|", destination);
    assert.ok(field?.kind === "field" && "action" in field);
    assert.equal(field.action, action);
    assert.equal(field.scriptEntity, scriptEntity);
    assert.deepEqual(field.existing, ["mode"]);
    const option = position("entity_id: ki|tchen", destination);
    assert.ok(option?.kind === "option" && "action" in option);
    assert.equal(option.action, action);
    assert.equal(option.scriptEntity, scriptEntity);
    assert.equal(option.field, "entity_id");
  }
});

test("legacy data.entity_id selects the script, not the nested input", () => {
  const draft = `actions:
  - action: script.turn_on
    data:
      entity_id: script.renamed
      variables:
        entity_id: kitchen`;
  const target = automationPosition(draft, draft.indexOf("renamed"));
  assert.equal(target?.kind, "entity");
  const input = automationPosition(draft, draft.indexOf("kitchen"));
  assert.ok(input?.kind === "option" && "action" in input);
  assert.equal(input.scriptEntity, scriptEntity);
  assert.equal(input.field, "entity_id");
});

test("do not guess a script for ambiguous or nonliteral targets", () => {
  for (const destination of [
    "",
    "target: {entity_id: [script.one, script.two]}",
    "target: {entity_id: [script.renamed], area_id: floor}",
    "target: {entity_id: script.one, entity_id: script.two}",
    "target: {entity_id: light.hall}",
    "target: {entity_id: !input script.renamed}",
    "target: {entity_id: '{{ target }}'}",
    "target: *other",
    target + "\n    entity_id: script.two",
    target + "\n    action: script.turn_on",
    target + "\n    data_template: *other",
  ]) {
    assert.equal(position("mo|", destination), undefined, destination);
    assert.equal(position("entity_id: |", destination), undefined, destination);
  }
  assert.equal(position("other:\n          mode: |"), undefined);
});

test("completions and hover resolve renamed script entities to their registered action", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "spook/editor/ownership")
          return [
            {
              entity_id: scriptEntity,
              script_key: "original",
              ownership: "managed",
            },
          ] as T;
        assert.equal(type, "get_services");
        return {
          script: {
            turn_on: { fields: { variables: {} } },
            renamed: { fields: { wrong: {} } },
            original: {
              fields: {
                mode: {
                  name: "Fan mode",
                  selector: { select: { options: ["slow", "fast"] } },
                },
                entity_id: { selector: { select: { options: ["kitchen"] } } },
              },
            },
          },
        } as T;
      },
    },
    ["editor.ownership"],
  );
  const field = position("entity_id: kitchen\n        mo|de: slow");
  const option = position("entity_id: |");
  assert.ok(field && option);
  assert.deepEqual(
    (await suggestions(data, field, "")).map((item) => item.label),
    ["mode"],
  );
  assert.deepEqual(
    (await suggestions(data, option, "")).map((item) => item.label),
    ["kitchen"],
  );
  assert.equal((await describe(data, field, "mode"))?.card?.title, "Fan mode");
});

for (const declared of [false, true]) {
  test(`script.turn_on offers one variables mapping ${declared ? "with" : "without"} service metadata`, async () => {
    const metadata = {
      name: "Script inputs",
      description: "Values for this run.",
    };
    const data = homeData({
      async request<T>(type: string) {
        assert.equal(type, "get_services");
        return {
          script: {
            turn_on: { fields: declared ? { variables: metadata } : {} },
            original: { fields: { mode: {} } },
          },
          light: { turn_on: { fields: { brightness: {} } } },
        } as T;
      },
    });
    async function variables(action: string, existing: string[] = []) {
      const items = await suggestions(
        data,
        { kind: "field", action, existing },
        "",
      );
      return items.filter((item) => item.label === "variables");
    }
    const items = await variables(action);
    assert.equal(items.length, 1);
    assert.equal(items[0].opensMapping, true);
    if (declared) {
      assert.equal(items[0].detail, metadata.name);
      assert.equal(items[0].description, metadata.description);
    }
    assert.deepEqual(await variables(action, ["variables"]), []);
    assert.deepEqual(await variables("script.original"), []);
    assert.deepEqual(await variables("light.turn_on"), []);
  });
}
