import assert from "node:assert/strict";
import test from "node:test";
import { selectorProblems } from "../../../../src/editor/configuration/blueprints/selector-problems.ts";

function blueprint(selector: string) {
  return `blueprint:
  name: Hall 👻
  domain: automation
  input:
    lamp:
      selector: ${selector}
actions:
  - action: !input lamp
`;
}

function issue(text: string) {
  const problems = selectorProblems(text);
  assert.equal(problems.length, 1, JSON.stringify(problems));
  const [problem] = problems;
  assert.equal(problem.code, "blueprint.selector");
  assert.ok(problem.message.trim());
  assert.ok(
    problem.start >= 0 &&
      problem.start < problem.end &&
      problem.end <= text.length,
  );
  return { ...problem, token: text.slice(problem.start, problem.end) };
}

test("suggest the corrected option at its exact range inside a blueprint input section", () => {
  const text = `blueprint:
  name: Hall 👻
  domain: script
  input:
    settings:
      input:
        lamp:
          selector:
            entity:
              mutiple: true # keep
sequence: []
`.replaceAll("\n", "\r\n");
  const problem = issue(text);
  assert.equal(problem.token, "mutiple");
  assert.ok(problem.replacements?.includes("multiple"));
  const fixed =
    text.slice(0, problem.start) + "multiple" + text.slice(problem.end);
  assert.deepEqual(selectorProblems(fixed), []);
});

test("locate unknown selector names and missing required options", () => {
  assert.equal(issue(blueprint("{entitty: {}}")).token, "entitty");
  const missing = issue(blueprint("{select: {multiple: true}}"));
  assert.match(missing.message, /options/);
  assert.deepEqual(
    selectorProblems(blueprint("{select: {options: [first, second]}}")),
    [],
  );
});

test("flag an invalid number mode and missing slider bounds", () => {
  const mode = issue(blueprint("{number: {mode: slidre}}"));
  assert.equal(mode.token, "slidre");
  const bounds = issue(blueprint("{number: {mode: slider, min: 0}}"));
  assert.match(bounds.message, /max/);
  assert.deepEqual(
    selectorProblems(
      blueprint("{number: {mode: 'slider', min: 0, max: 10, step: 0.5}}"),
    ),
    [],
  );
});

test("reordering requires multiple selections", () => {
  for (const selector of ["area", "entity"]) {
    assert.match(
      issue(blueprint(`{${selector}: {reorder: true}}`)).message,
      /multiple/,
    );
    assert.deepEqual(
      selectorProblems(
        blueprint(`{${selector}: {multiple: true, reorder: true}}`),
      ),
      [],
    );
  }
});

test("allow boolean spellings accepted by the corresponding Home Assistant schema", () => {
  for (const raw of [
    "{entity: {multiple: 'true'}}",
    "{area: {multiple: 'YES', reorder: 'on'}}",
    "{select: {options: [one], sort: 'false'}}",
    "{entity: {multiple: 1}}",
    "{duration: {enable_day: 'enable', enable_second: 'disable'}}",
    "{text: {multiline: yes, multiple: off, read_only: True}}",
    "{number: {mode: \"box\", step: '0.5'}}",
  ])
    assert.deepEqual(selectorProblems(blueprint(raw)), [], raw);
});

test("defer selector checks for unresolved tags, merges and unrelated YAML", () => {
  for (const raw of [
    "!include selector.yaml",
    "{select: !include settings.yaml}",
    "{number: {mode: !input mode}}",
    "{number: {mode: !secret mode}}",
    "{select: {<<: *defaults, multiple: true}}",
  ])
    assert.deepEqual(selectorProblems(blueprint(raw)), [], raw);
  assert.deepEqual(selectorProblems("selector: {entity: {mutiple: true}}"), []);
});

test("script diagnostics check only direct selectors on root fields", () => {
  const text = `fields:
  lamp:
    selector: {entity: {mutiple: true}}
    example: {selector: {entitty: {}}}
  other:
    input: {nested: {selector: {entitty: {}}}}
  room:
    selector: {aera: {}}
sequence:
  - variables: {fields: {device: {selector: {devic: {}}}}}
`;
  assert.deepEqual(selectorProblems(text), []);
  const problems = selectorProblems(text, "script");
  assert.deepEqual(
    problems.map(({ start, end }) => text.slice(start, end)),
    ["mutiple", "aera"],
  );
  for (const problem of problems) {
    assert.equal(problem.code, "script.selector");
    assert.doesNotMatch(problem.message, /blueprint/i);
  }
  assert.ok(problems[0].replacements?.includes("multiple"));
  assert.deepEqual(selectorProblems(blueprint("{entitty: {}}"), "script"), []);
});
