import assert from "node:assert/strict";
import test from "node:test";

import {
  type ParsedFile,
  project,
} from "../../../../src/editor/configuration/project.ts";

const definition = "blueprints/automation/hall.yaml";
const parent = "automations.yaml";
const child = "options/nested/values.yaml";
const blueprint = `blueprint:
  domain: automation
  input:
    motion_sensor: {selector: {entity: {}}}
    destination: {selector: {target: {}}}
    entity_id: {selector: {text: {}}}
triggers:
  - trigger: state
    entity_id: !input motion_sensor
actions:
  - action: light.turn_on
    target: !input destination
  - action: notify.notify
    data:
      message: !input entity_id
`;

function fixture() {
  const files: Record<string, string> = {
    "configuration.yaml": "automation: !include automations.yaml",
    [definition]: blueprint,
    [parent]: `- use_blueprint:
    path: hall.yaml
    input:
      motion_sensor: "binary_sensor.motion"
      destination: {entity_id: light.hall}
      entity_id: sensor.prose
- use_blueprint:
    path: hall.yaml
    input: !include options/hall.yaml
`,
    "options/hall.yaml": "!include nested/values.yaml",
    [child]: [
      "'motion_sensor': binary_sensor.motion",
      "destination:",
      "  entity_id: ['light.hall']",
      "entity_id: sensor.prose",
    ].join("\r\n"),
  };
  const parsed = new Map<string, ParsedFile>();
  const load = () =>
    project(
      {
        async read(path) {
          if (!(path in files)) throw new Error("Unreadable");
          return files[path];
        },
        async list(path) {
          const prefix = path ? path + "/" : "";
          const names = new Map<string, boolean>();
          for (const file of Object.keys(files)) {
            if (!file.startsWith(prefix)) continue;
            const [name, child] = file.slice(prefix.length).split("/");
            names.set(name, !!child);
          }
          return [...names].map(([name, directory]) => ({ name, directory }));
        },
      },
      parsed,
    );
  return { files, parsed, load };
}

for (const id of ["binary_sensor.motion", "light.hall"]) {
  test(`${id} resolves between inline and chained included blueprint inputs`, async () => {
    const { files, load } = fixture();
    const data = await load();
    const expected = [parent, child].map((path) => {
      const before = files[path].split(id)[0].split("\n");
      const line = before.length;
      const col = before.at(-1)!.length + 1;
      return {
        path,
        start: { line, col },
        end: { line, col: col + id.length },
      };
    });
    assert.deepEqual(data.entityReferences(id), expected);
    for (const path of [parent, child])
      assert.deepEqual(
        data.entityLocations(path, files[path].indexOf(id) + 2),
        expected,
      );
  });
}

test("a text input named entity_id does not make its value a reference", async () => {
  const { files, load } = fixture();
  const data = await load();
  assert.deepEqual(data.entityReferences("sensor.prose"), []);
  for (const path of [parent, child])
    assert.deepEqual(
      data.entityLocations(path, files[path].indexOf("sensor.prose")),
      [],
    );
});

test("changing only the definition refreshes selectors for cached instances and included values", async () => {
  const { files, parsed, load } = fixture();
  const id = "binary_sensor.motion";
  assert.equal((await load()).entityReferences(id).length, 2);
  files[definition] = blueprint.replace(
    "selector: {entity:",
    "selector: {text:",
  );
  parsed.delete(definition);
  const updated = await load();
  assert.deepEqual(updated.entityReferences(id), []);
  for (const path of [parent, child])
    assert.deepEqual(
      updated.entityLocations(path, files[path].indexOf(id)),
      [],
    );
  assert.equal(updated.entityReferences("light.hall").length, 2);
  files[definition] = blueprint;
  parsed.delete(definition);
  assert.equal((await load()).entityReferences(id).length, 2);
});

test("cached inline inputs are scanned once across ordinary and template references", async () => {
  const { files, parsed, load } = fixture();
  const ordinary = "- triggers: [{trigger: state, entity_id: light.normal}]\n";
  const inline = `- use_blueprint:
    path: hall.yaml
    input:
      entity_id: sensor.prose
      message: "{{ states('sensor.inside') }}"
`;
  files[parent] = ordinary + (inline + ordinary).repeat(32);
  await load();
  const items = parsed.get(parent)!.blueprints!.items;
  let reads = 0;
  for (const item of items) {
    const end = item.inputEnd;
    Object.defineProperty(item, "inputEnd", {
      get() {
        reads++;
        return end;
      },
    });
  }
  const data = await load();
  assert.equal(data.entityReferences("light.normal").length, 33);
  assert.equal(data.entityReferences("sensor.inside").length, 32);
  assert.deepEqual(data.entityReferences("sensor.prose"), []);
  assert.ok(reads < items.length * 8);
});

test("included text inputs retain template references", async () => {
  const { files, load } = fixture();
  files[child] = `entity_id: "{{ states('sensor.inside') }}"\n`;
  const data = await load();
  assert.deepEqual(
    data.entityReferences("sensor.inside").map((ref) => ref.path),
    [child],
  );
});
