import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CompletionItemKind = {}, languages = {}, Disposable = {};
  export class SnippetString {}
  export class CompletionItem {}
  export class Range {}
  export class Hover {}
  export class MarkdownString {}
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { includedPosition, localPosition, outsideInstances } =
  await import("../../../../src/editor/configuration/blueprints/position.ts").finally(
    () => hooks.deregister(),
  );

function lookup(source: string) {
  const offset = source.indexOf("¦");
  const text = source.replace("¦", "");
  return { text, offset, hit: localPosition(text, offset) };
}

test("complete only the selected blueprint in packages, lists and script dictionaries", () => {
  for (const [prefix, domain] of [
    ["automation morning:\n  - ", "automation"],
    ["script:\n  wake:\n    ", "script"],
    ["template:\n  - ", "template"],
    ["wake:\n    ", undefined],
    ["- ", undefined],
    ["", undefined],
  ] as const) {
    const { text, offset, hit } = lookup(
      `# 👻
${prefix}use_blueprint:
      path: author/morning.yaml
      input:
        lamp:   light.k¦
`.replaceAll("\n", "\r\n"),
    );
    assert.ok(hit, prefix);
    assert.equal(hit.item.domain, domain);
    assert.equal(hit.position.kind, "value");
    assert.equal(hit.position.input, "lamp");
    assert.equal(hit.position.end, offset);
    assert.equal(text.slice(hit.position.start, hit.position.end), "light.k");
    assert.deepEqual(hit.position.block, {
      start: text.indexOf("   light.k"),
      indent: 8,
    });
  }
});

test("retain absolute path and sibling offsets after an unfinished field key", () => {
  const { text, hit } = lookup(`automation:
  - use_blueprint: {path: ignored.yaml}
  - use_blueprint: # selected
      # comments between keys
      input:
        lamps:
          area_id: study
          ent¦
        mode: night
      path: chosen.yaml
  - alias: Other
`);
  assert.ok(hit);
  const { item, position } = hit;
  assert.equal(position.kind, "field");
  assert.equal(position.input, "lamps");
  assert.deepEqual([...position.used], ["area_id"]);
  assert.equal(text.slice(position.start, position.end), "ent");
  assert.equal(text.slice(item.start, item.end), "chosen.yaml");
  const mode = item.inputs.get("mode")!;
  assert.equal(text.slice(mode.start, mode.end), "mode");
  assert.equal(
    text.slice(item.bodyStart, item.bodyEnd).trimEnd().endsWith("chosen.yaml"),
    true,
  );
  assert.equal(
    text
      .slice(item.inputStart, item.inputEnd)
      .trimEnd()
      .endsWith("mode: night"),
    true,
  );
});

test("preserve quotes, list siblings and target fields at the cursor", () => {
  for (const [field, indent] of [
    [true, "          "],
    [false, "        "],
  ] as const) {
    const { text, hit } = lookup(`script:
  wake:
    use_blueprint:
      path: morning.yaml
      input:
        lamps:
${field ? "          entity_id:\n" : ""}${indent}  - light.hall
${indent}  - 'light.b¦' # room
${indent}  - light.table`);
    assert.ok(hit);
    const { position } = hit;
    assert.equal(position.kind, "value");
    assert.equal(position.field, field ? "entity_id" : undefined);
    assert.equal(position.list, true);
    assert.equal(position.quote, "'");
    assert.equal(text.slice(position.start, position.end), "'light.b'");
    assert.deepEqual(position.existing, ["light.hall", "light.table"]);
  }
});

test("empty values, open quotes and nested target values", () => {
  const header = "use_blueprint:\n  path: morning.yaml\n  input:\n    lamps:";
  for (const value of [
    " ¦",
    " 'li¦",
    ' "li¦',
    "\n      entity_id: ¦",
    "\n      - ¦",
  ]) {
    const { hit } = lookup(header + value);
    assert.equal(hit?.position.kind, "value", value);
  }
});

test("skip input keys, paths, arbitrary action payloads and unsafe cursor lines", () => {
  const header = "use_blueprint:\n  path: morning.yaml\n  input:\n    ";
  for (const value of [
    "use_blueprint:\n  path: mor¦",
    header + "lam¦",
    header + "lamps: [light.a¦]",
    header + "lamps: !secret key¦",
    header + "lamps: li¦ght.other",
    header + "lamps: &shared li¦",
    header.replace("use_blueprint:", "use_blueprint: &shared") + "lamps: li¦",
    header + "lamps: |\n      lamp: li¦",
    header + "lamps: li¦\n    lamps: x",
    header.replace("morning.yaml", "../unsafe.yaml") + "lamps: li¦",
    "actions:\n  - data:\n      use_blueprint:\n        path: morning.yaml\n        input:\n          lamps: li¦",
    "other: |\n  use_blueprint:\n    path: morning.yaml\n    input:\n      lamps: li¦",
  ])
    assert.equal(lookup(value).hit, undefined, value);
});

test("a quoted input key may contain a colon", () => {
  const { text, hit } = lookup(`template:
  - use_blueprint:
      path: values.yaml
      input:
        "key:with-colon": li¦`);
  assert.ok(hit);
  assert.equal(hit.position.kind, "value");
  assert.equal(hit.position.input, "key:with-colon");
  assert.equal(text.slice(hit.position.start, hit.position.end), "li");
  assert.equal(hit.position.block?.start, text.lastIndexOf(":") + 1);
});

function included(raw: string) {
  const offset = raw.indexOf("¦");
  const text = raw.replace("¦", "");
  return { text, offset, position: includedPosition(text, offset) };
}

test("complete standalone included input keys, including empty and trailing lines", () => {
  for (const raw of [
    "¦",
    "la¦",
    "# 👻\r\nmode: day\r\nla¦ # key\r\n",
    "mode: day\n¦",
  ]) {
    const { position, text, offset } = included(raw);
    assert.ok(position, raw);
    assert.equal(position.kind, "input");
    assert.equal(position.end, offset);
    assert.equal(
      text.slice(position.start, position.end),
      raw.includes("la¦") ? "la" : "",
    );
    assert.deepEqual([...position.used], raw.includes("mode:") ? ["mode"] : []);
  }
});

test("translate included scalar and target field block positions to original offsets", () => {
  for (const [raw, indent] of [
    ["lamp:   li¦", 0],
    ["# 👻\r\nlamps:\r\n  entity_id:   li¦ # room\r\n", 2],
    ["    'lamps':\n        entity_id:   li¦", 8],
  ] as const) {
    const { position, text } = included(raw);
    assert.ok(position, raw);
    assert.equal(position.kind, "value");
    assert.equal(text.slice(position.start, position.end), "li");
    assert.equal(position.field, indent ? "entity_id" : undefined);
    assert.deepEqual(position.block, { indent, start: text.indexOf("   li") });
  }
  const { text, position } = included(
    "lamps:\n  area_id: office\n  ent¦\nmode: day",
  );
  assert.ok(position);
  assert.equal(position.kind, "field");
  assert.equal(text.slice(position.start, position.end), "ent");
  assert.deepEqual([...position.used], ["area_id"]);
});

test("included list values preserve quotes and siblings", () => {
  const { position, text } = included(
    "lamps:\n  - light.desk\n  - 'light.b¦'\n  - light.hall",
  );
  assert.ok(position);
  assert.equal(position.kind, "value");
  assert.equal(position.list, true);
  assert.equal(text.slice(position.start, position.end), "'light.b'");
  assert.deepEqual(position.existing, ["light.desk", "light.hall"]);
});

test("included input completion skips unsafe, malformed and unrelated shapes", () => {
  for (const raw of [
    "- lamp: li¦",
    "lamp: &anchor li¦",
    "lamp: !secret li¦",
    "lamp: li¦ght",
    "lamp: li¦\nlamp: other",
    "lamp: li¦\nother: [",
    "lamp: li¦\n---\nother: x",
    "lamp: |\n  entity_id: li¦",
    "!custom\nlamp: li¦",
    "<<: *other\nlamp: li¦",
    "use_blueprint:\n  path: demo¦",
    "{lamp: li¦}",
  ])
    assert.equal(included(raw).position, undefined, raw);
});

test("only look for a blueprint in an automation that has one", () => {
  const text =
    "- actions:\n    - \n- use_blueprint:\n    path: hall.yaml\n    input:\n      \n- mode: \n";
  const doc = { version: 1, getText: () => text };
  const outside = (before: string, domain = "automation") =>
    outsideInstances(doc, text.indexOf(before) + before.length, domain);
  assert.ok(outside("    - "));
  assert.ok(outside("- mode: "));
  assert.ok(!outside("path: ha"));
  assert.ok(!outside("input:\n      "));
  // Nothing is known about what a file like this holds.
  assert.ok(!outside("    - ", "fragment"));
  const broken = { version: 1, getText: () => "- [\n" + text };
  assert.ok(!outsideInstances(broken, 20, "automation"));
});
