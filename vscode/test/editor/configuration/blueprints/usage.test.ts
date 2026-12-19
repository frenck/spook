import {
  blueprint,
  instance,
  instances,
} from "../../../../src/editor/configuration/blueprints/inputs.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { project } from "../../../../src/editor/configuration/project.ts";
import {
  blueprintProblems,
  instancePosition,
  inputKey,
  requiredInputs,
  instanceReferences,
} from "../../../../src/editor/configuration/blueprints/usage.ts";

const definition = `blueprint:
  domain: automation
  input:
    lamp:
      name: Light
      selector:
        entity: {}
    delay:
      default: 10
actions:
  - action: light.turn_on
    target:
      entity_id: !input lamp
`;
async function fixture(model = definition) {
  const reads: string[] = [];
  const data = await project({
    async list(path) {
      switch (path) {
        case "":
          return [
            { name: "configuration.yaml", directory: false },
            { name: "hall.yaml", directory: false },
            { name: "blueprints", directory: true },
          ];
        case "blueprints":
          return [{ name: "automation", directory: true }];
        case "blueprints/automation":
          return [{ name: "test.yaml", directory: false }];
        default:
          return [];
      }
    },
    async read(path) {
      reads.push(path);
      if (path === "configuration.yaml")
        return "automation: !include hall.yaml";
      if (path === "hall.yaml") return "[]";
      return model;
    },
  });
  return { source: { data, path: "hall.yaml" }, reads };
}
test("report missing and unknown instance inputs against the owning blueprint", async () => {
  const { source, reads } = await fixture();
  const text =
    "- use_blueprint: {path: test.yaml, input: {wrong: value}}\n- use_blueprint: {path: test.yaml, input: {lamp: light.room}}";
  const issues = await blueprintProblems(source, text);
  assert.deepEqual(
    issues.map((issue) => text.slice(issue.start, issue.end)),
    ["wrong", "input"],
  );
  assert.equal(reads.filter((r) => r.endsWith("test.yaml")).length, 1);
  assert.match(
    (await blueprintProblems(source, "use_blueprint: {path: missing.yaml}"))[0]
      .message,
    /not found/,
  );
});
test("missing inputs point to the owning key and select the right fix in a list", async () => {
  const { source } = await fixture();
  const text = `- use_blueprint:
    path: test.yaml
- use_blueprint:
    path: test.yaml
    input:
      delay: 2
`;
  const issues = await blueprintProblems(source, text);
  const items = instances(text);
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["use_blueprint", "input"],
  );
  for (const [index, issue] of issues.entries()) {
    const item = items.find(
      ({ missingInputSpan }) =>
        missingInputSpan.start === issue.start &&
        missingInputSpan.end === issue.end,
    );
    assert.equal(item, items[index]);
    assert.ok(requiredInputs(text, item!, blueprint(definition)!));
  }
});

test("use package ownership even when a file contains several domains", async () => {
  const { source } = await fixture();
  const config = { ...source, path: "configuration.yaml" };
  assert.deepEqual(
    await blueprintProblems(
      config,
      "automation night:\n  - use_blueprint: {path: test.yaml,input: {lamp: light.hall}}",
    ),
    [],
  );
  assert.match(
    (
      await blueprintProblems(
        config,
        "script:\n  hall:\n    use_blueprint: {path: test.yaml}",
      )
    )[0].message,
    /not found/,
  );
});
test("probe paths and missing input names only in real instance positions", () => {
  const path = "- use_blueprint:\n    path: home/";
  assert.equal(instancePosition(path, path.length)?.kind, "path");
  const input =
    "- use_blueprint:\n    path: test.yaml\n    input:\n      lamp: light.hall\n      de";
  const result = instancePosition(input, input.length);
  assert.equal(result?.kind, "input");
  assert.deepEqual([...result!.item.inputs.keys()], ["lamp"]);
  for (const ignored of [
    "description: |\n  use_blueprint:\n    path: ",
    "action:\n  - data:\n      use_blueprint:\n        path: ",
    "use_blueprint:\n  path: test.yaml\n  input:\n    nested:\n      va",
    "- use_blueprint:\n    path: test.yaml\n    other:\n      la",
  ]) {
    assert.equal(instancePosition(ignored, ignored.length), undefined);
  }
});

test("references identify only the matching domain, file and input including CRLF positions", async () => {
  const data = await project({
    async list() {
      return [{ name: "configuration.yaml", directory: false }];
    },
    async read() {
      return [
        "automation:",
        "  - use_blueprint:",
        "      path: home/hall.yaml",
        "      input:",
        "        lamp: light.hall",
        "  - use_blueprint: {path: home/other.yaml, input: {lamp: light.room}}",
        "script:",
        "  night:",
        "    use_blueprint: {path: home/hall.yaml, input: {lamp: light.office}}",
      ].join("\r\n");
    },
  });
  const path = "blueprints/automation/home/hall.yaml";
  assert.deepEqual(instanceReferences(data, path, "lamp"), [
    {
      path: "configuration.yaml",
      start: { line: 5, col: 9 },
      end: { line: 5, col: 13 },
    },
  ]);
  assert.equal(instanceReferences(data, path)[0].start.line, 3);
  assert.deepEqual(instanceReferences(data, path, "delay"), []);
});

test("insert only missing required keys, keeping comments, indent and existing values", () => {
  const model = blueprint(definition)!;
  for (const [text, expected] of [
    [
      "use_blueprint:\n  path: test.yaml # note",
      "use_blueprint:\n  path: test.yaml # note\n  input:\n    lamp: ",
    ],
    [
      "use_blueprint:\r\n  path: test.yaml\r\n  input: # note\r\n",
      "use_blueprint:\r\n  path: test.yaml\r\n  input: # note\r\n    lamp: \r\n",
    ],
    [
      "use_blueprint:\n  path: test.yaml\n  input:\n      delay: 42\n",
      "use_blueprint:\n  path: test.yaml\n  input:\n      lamp: \n      delay: 42\n",
    ],
  ]) {
    const plan = requiredInputs(text, instance(text)!, model)!;
    assert.equal(
      text.slice(0, plan.offset) +
        plan.prefix +
        plan.fields.join("") +
        text.slice(plan.offset),
      expected,
    );
  }
});

test("never rewrite flow mappings, explicit null, or populated required keys", () => {
  for (const text of [
    "use_blueprint: {path: test.yaml}",
    "use_blueprint:\n  path: test.yaml\n  input: {}",
    "use_blueprint:\n  path: test.yaml\n  input: null",
    "use_blueprint:\n  path: test.yaml\n  input:\n    lamp: light.room",
  ]) {
    assert.equal(
      requiredInputs(text, instance(text)!, blueprint(definition)!),
      undefined,
    );
  }
});

test("quote mapping keys that Home Assistant would otherwise coerce", () => {
  for (const key of [
    "on",
    "Off",
    "yes",
    "No",
    "01",
    "null",
    "1.5",
    "2000-01-02",
    "true",
    "x # y",
  ])
    assert.equal(inputKey(key), JSON.stringify(key));
  assert.equal(inputKey("light_target"), "light_target");
  const model = blueprint(
    'blueprint: {domain: automation, input: {"on": {}, "01": {}}}',
  )!;
  const text = "use_blueprint:\n  path: test.yaml";
  assert.deepEqual(requiredInputs(text, instance(text)!, model)?.fields, [
    '\n    "on": ',
    '\n    "01": ',
  ]);
});

test("selector feedback stays attached to literal inputs in the right instance", async () => {
  const { source } = await fixture(
    definition.replace(
      "default: 10",
      "default: 10\n      selector:\n        number: {min: 1, max: 30}",
    ),
  );
  const text = [
    "- use_blueprint: {path: test.yaml, input: {lamp: light.room, delay: 20}}",
    "- use_blueprint:",
    "    path: test.yaml",
    "    input:",
    "      lamp: wrong",
    "      delay: 31",
    "- use_blueprint: {path: test.yaml, input: {lamp: !secret lamp, delay: '{{ wait }}'}}",
    "- actions: [{action: test.run, data: {use_blueprint: {path: test.yaml, input: {lamp: bogus}}}}]",
  ].join("\r\n");
  const findings = await blueprintProblems(source, text);
  assert.deepEqual(
    findings.map(({ start, end }) => text.slice(start, end)),
    ["wrong", "31"],
  );
  assert.match(findings[0].message, /entity ID/);
  assert.match(findings[1].message, /maximum/);
});

test("blank required values and select lists have separate feedback from omitted inputs", async () => {
  const { source } = await fixture(
    definition.replace(
      "default: 10",
      "selector: {select: {options: [short, long], multiple: true}}",
    ),
  );
  const text =
    "- use_blueprint:\n    path: test.yaml\n    input:\n      lamp:\n      delay: [long, other]";
  const findings = await blueprintProblems(source, text);
  assert.deepEqual(
    findings.map(({ start, end }) => text.slice(start, end)),
    ["lamp", "other"],
  );
  assert.match(findings[0].message, /Light/);
  assert.match(findings[1].message, /options/);
  assert(!findings.some((problem) => problem.kind === "missing"));
});

test("local folder probes preserve comments and refuse unsafe or partial suffixes", () => {
  const prefix = "script:\r\n  wake:\r\n    use_blueprint:\r\n      path: ";
  for (const scalar of [
    '"author/|" # keep',
    "'author/|",
    "author/|",
    "author/sub| # keep",
  ]) {
    const text = prefix + scalar.replace("|", "");
    const hit = instancePosition(text, prefix.length + scalar.indexOf("|"));
    assert.ok(hit?.kind === "path");
    assert.equal(hit.item.domain, "script");
    assert.equal(hit.directory, "author/");
    assert.equal(
      text.slice(hit.start, hit.end),
      scalar.split(" #")[0].replace("|", ""),
    );
  }
  for (const scalar of [
    "../|",
    "author//|",
    "/|",
    "!include other|",
    "'author/|\"",
    "author/|more.yaml",
    "'author/|more.yaml'",
    "{{ root }}|",
  ]) {
    assert.equal(
      instancePosition(
        prefix + scalar.replace("|", ""),
        prefix.length + scalar.indexOf("|"),
      ),
      undefined,
      scalar,
    );
  }
});
