import assert from "node:assert/strict";
import test from "node:test";

import {
  blueprintProblems,
  instanceReferences,
} from "../../../../src/editor/configuration/blueprints/usage.ts";
import { project } from "../../../../src/editor/configuration/project.ts";

const definition = "blueprints/automation/hall.yaml";
const parent = "automations.yaml";
const child = "options/hall.yaml";
const other = "options/other.yaml";
const instance = `- use_blueprint:
    path: hall.yaml
    input: !include options/hall.yaml
`;

async function fixture(options?: string, nested?: string, extra = "") {
  const files: Record<string, string | undefined> = {
    "configuration.yaml":
      "automation: !include automations.yaml\nhomeassistant:\n  customize:\n    light.hall: !include options/other.yaml",
    [definition]: `blueprint:
  domain: automation
  input:
    lamp: {}
    delay: {default: 10, selector: {number: {min: 1}}}
actions:
  - action: light.turn_on
    target:
      entity_id: !input lamp
`,
    [parent]: instance + extra,
    [child]: options,
    "options/nested/values.yaml": nested,
    [other]: "lamp: light.other\nwrong: true",
  };
  const data = await project({
    async read(path) {
      const text = files[path];
      if (text === undefined) throw new Error("Unreadable");
      return text;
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
  });
  return {
    data,
    problems: (path: string) => blueprintProblems({ data, path }, files[path]!),
  };
}

test("references follow chained includes to the quoted key in the owning input file", async () => {
  const path = "options/nested/values.yaml";
  const { data, problems } = await fixture(
    "!include nested/values.yaml",
    '# Hall\r\n"lamp": light.hall\r\n',
  );
  assert.deepEqual(instanceReferences(data, definition, "lamp"), [
    { path, start: { line: 2, col: 1 }, end: { line: 2, col: 7 } },
  ]);
  assert.deepEqual(
    instanceReferences(data, definition).map((hit) => hit.path),
    [parent],
  );
  for (const file of [parent, child, path, other])
    assert.deepEqual(await problems(file), []);
});

test("unknown inputs are reported on the included key alone", async () => {
  const text = "lamp: light.hall\n'wrong': true";
  const { problems } = await fixture(text);
  assert.deepEqual(await problems(parent), []);
  const issues = await problems(child);
  assert.equal(issues.length, 1);
  assert.equal(text.slice(issues[0].start, issues[0].end), "'wrong'");
  assert.match(issues[0].message, /Unknown blueprint input/);
  assert.deepEqual(await problems(other), []);
});

test("a resolved mapping without a required value reports the parent input key", async () => {
  const { problems } = await fixture("delay: 5");
  const issues = await problems(parent);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "missing");
  assert.match(issues[0].message, /lamp/);
  assert.equal(instance.slice(issues[0].start, issues[0].end), "input");
  assert.deepEqual(await problems(child), []);
});

test("unreadable and cyclic includes do not imply missing inputs", async () => {
  for (const options of [undefined, "!include nested/values.yaml"]) {
    const { data, problems } = await fixture(options, "!include ../hall.yaml");
    assert.deepEqual(await problems(parent), []);
    assert.deepEqual(instanceReferences(data, definition, "lamp"), []);
  }
});

test("a shared file has one reference when all uses agree, none for conflicting owners", async () => {
  for (const [extra, count] of [
    [instance, 1],
    [instance.replace("path: hall", "path: porch"), 0],
    ["- variables:\n    values: !include options/hall.yaml", 0],
  ] as const) {
    const { data, problems } = await fixture(
      "lamp: light.hall\ndelay: 0",
      undefined,
      extra,
    );
    assert.equal(instanceReferences(data, definition, "lamp").length, count);
    const issues = await problems(child);
    assert.equal(issues.length, count);
    if (count) assert.match(issues[0].message, /minimum/);
  }
});
