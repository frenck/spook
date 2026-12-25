import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { functionCatalog } from "../../../src/editor/templates/template-functions.ts";
import type { InputFields } from "../../../src/editor/validation/input-schema.ts";

const yaml = new URL(import.meta.resolve("yaml"));
const countedYaml =
  "data:text/javascript," +
  encodeURIComponent(`
  export * from "${yaml}";
  import * as yaml from "${yaml}";
  export const parsed = [];
  export function parseDocument(text, options) {
    parsed.push(text);
    return yaml.parseDocument(text, options);
  }
`);
const { parsed } = (await import(countedYaml)) as { parsed: string[] };
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "yaml"
      ? { url: countedYaml, shortCircuit: true }
      : next(name, context),
});
const { configurationYaml, documentSections, sectionYaml } =
  await import("../../../src/editor/configuration/sections.ts");
const { sectionProblems } =
  await import("../../../src/editor/configuration/section-problems.ts");
const { actionIssues } =
  await import("../../../src/editor/validation/action-issues.ts");
const { configurationInputProblems } =
  await import("../../../src/editor/validation/input-problems.ts");
const { calls } =
  await import("../../../src/editor/validation/capabilities/calls.ts");
const { configurationTargets } =
  await import("../../../src/editor/targets/target-references.ts");
const { configurationTemplates } =
  await import("../../../src/editor/targets/template-references.ts");
const { placesOf } =
  await import("../../../src/editor/targets/missing/uses.ts");
const { scriptCallSites } =
  await import("../../../src/editor/scripts/input-sites.ts");
const { callProblems } =
  await import("../../../src/editor/templates/calls/problems.ts");
const { project } =
  await import("../../../src/editor/configuration/project.ts");
const { colorValues } =
  await import("../../../src/editor/yaml/color-values.ts");
const { scriptPosition } =
  await import("../../../src/editor/navigation/script-links.ts");
const { configurationKey, configurationSuggestions } =
  await import("../../../src/editor/configuration/authoring/configuration-key.ts");
const { integrationValues } =
  await import("../../../src/editor/configuration/authoring/integration-values.ts");
hooks.deregister();

const row = `- triggers:
    - trigger: state
      entity_id: light.hall
      for: {minute: 5}
  actions:
    - action: light.turn_off
      target: {entity_id: light.hall}
      data: {flash: short}
      response_variable: ""
    - action: script.hello
    - variables: {hall: "{{ states('light.hall', 1) }}"}
`;

const fields: InputFields = Object.assign(
  new Map([["transition", { required: false }]]),
  {
    closed: true as const,
  },
);

const functions = functionCatalog([
  {
    name: "states",
    kind: "function",
    parameters: [{ name: "entity_id", kind: "both", required: true }],
  },
]);

function document(text = row.repeat(2)) {
  return {
    version: 1,
    getText: () => text,
    type(next: string) {
      this.version++;
      text = next;
    },
  };
}

async function check(doc: ReturnType<typeof document>) {
  const sections = documentSections(doc, "automation");
  return {
    local: sectionProblems(doc, "automation").map(({ start }) => start),
    inputs: (
      await configurationInputProblems(
        sections,
        async (_, scope) => (scope === "action" ? fields : new Map()),
        () => false,
      )
    ).map(({ start }) => start),
    actions: actionIssues(
      sections,
      new Set(["light.turn_on", "script.hello"]),
    ).map(({ start }) => start),
    targets: sections.flatMap(calls).map(({ targets }) => targets[0].start),
    uses: configurationTargets(sections).map(({ start }) => start),
    templates: configurationTemplates(sections).map(({ start }) => start),
    scripts: sections.flatMap(scriptCallSites).map(({ start }) => start),
    functions: (
      await callProblems(
        sections,
        { functions: async () => functions },
        () => false,
      )
    ).map(({ start }) => start),
    rows: placesOf(doc.getText(), { domain: "automation" }, sections).map(
      ({ kind }) => kind,
    ),
  };
}

function freeze(value: unknown) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  Object.values(value).forEach(freeze);
}

test("the checks of a file parse each of its automations once", async () => {
  const doc = document();
  const sections = documentSections(doc, "automation");
  assert.equal(sections.length, 2);
  parsed.length = 0;

  const found = await check(doc);
  const again = await check(doc);

  assert.deepEqual(
    parsed,
    sections.map(({ text }) => text),
  );
  assert.deepEqual(again, found);

  // Everything is found in both, at its place in the file.
  const places = (word: string) =>
    [0, row.length].map((start) => start + row.indexOf(word));
  assert.deepEqual(found, {
    local: places("minute").flatMap((start, index) => [
      start,
      places('""')[index],
    ]),
    inputs: places("flash"),
    actions: places("light.turn_off"),
    targets: places("light.hall}"),
    uses: [0, row.length].flatMap((start) =>
      ["light.hall\n", "light.hall}"].map((id) => start + row.indexOf(id)),
    ),
    templates: places("light.hall'"),
    scripts: places("script.hello"),
    functions: places("1) }}"),
    rows: places("").flatMap(() => [
      "trigger",
      "action",
      "action",
      "action",
      "template",
    ]),
  });
});

test("an edit in one automation parses only that one again", async () => {
  const doc = document(row.repeat(3));
  await check(doc);
  parsed.length = 0;

  // The second one grows, so the third one moves.
  const edited = row + row.replace("light.hall\n", "light.staircase\n") + row;
  doc.type(edited);
  const found = await check(doc);

  assert.deepEqual(parsed, [
    edited,
    documentSections(doc, "automation")[1].text,
  ]);
  assert.deepEqual(found, await check(document(edited)));
});

test("half typed YAML in between does not cost the other automations", async () => {
  const doc = document();
  await check(doc);

  doc.type(row.repeat(2) + "- [");
  assert.deepEqual(documentSections(doc, "automation"), []);
  await check(doc);
  parsed.length = 0;

  doc.type(row.repeat(2));
  await check(doc);
  assert.deepEqual(parsed, [row.repeat(2)]);
});

test("no check changes the tree it shares", async () => {
  const doc = document();
  const expected = await check(document());
  for (const section of documentSections(doc, "automation"))
    freeze(sectionYaml(section).contents);
  assert.deepEqual(await check(doc), expected);
});

test("colors and script names use the file that is parsed already", () => {
  const doc = document(
    "- actions:\n    - action: script.\n      color: '#fff'\n",
  );
  const text = doc.getText();
  configurationYaml(doc);
  const cursor = text.indexOf("script.") + "script.".length;
  parsed.length = 0;

  const parts = documentSections(doc, "automation");
  assert.equal(scriptPosition(text, parts, cursor)?.kind, "action");
  assert.equal(colorValues(doc, "automation").length, 1);
  // Only the automation at the cursor is read again, to see what fits there.
  assert.ok(!parsed.includes(text));
  assert.ok(parsed.every((part) => part.length <= text.length));
});

test("an automation is not searched for keys of integrations", () => {
  const text = "- mode: \n  al";
  parsed.length = 0;
  for (const area of ["automation", "script", "scene", "fragment"]) {
    assert.equal(configurationKey(text, 3, area), undefined);
    assert.deepEqual(configurationSuggestions(text, text.length, area), []);
    assert.equal(integrationValues(text, "- mode: ".length, area), undefined);
  }
  assert.deepEqual(parsed, []);

  assert.ok(configurationSuggestions("tem", 3, "root").length);
  assert.equal(parsed.length, 1);
});

test("the project reads an open file through its editor, if that has the same text", async () => {
  const text = "- id: porch\n  triggers: []\n  actions: []\n";
  const scan = async (open: ReturnType<typeof document>) => {
    configurationYaml(open);
    parsed.length = 0;
    const { definitions } = await project({
      list: async () => [
        { name: "configuration.yaml", directory: false },
        { name: "automations.yaml", directory: false },
      ],
      read: async (path) =>
        path === "automations.yaml"
          ? text
          : "automation: !include automations.yaml",
      open: (path) => (path === "automations.yaml" ? open : undefined),
    });
    return {
      ids: definitions.map(({ uniqueId, start }) => [uniqueId, start]),
      reads: parsed.filter((source) => source === text).length,
    };
  };

  const shared = await scan(document(text));
  const typedOn = await scan(document("# new line\n" + text));
  assert.deepEqual(shared.ids, [["porch", text.indexOf("porch")]]);
  assert.deepEqual(typedOn.ids, shared.ids);
  assert.equal(typedOn.reads, shared.reads + 1);
});
