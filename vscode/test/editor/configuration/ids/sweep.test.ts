import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";
import { isAlias, isMap, isScalar, type Pair, visit } from "yaml";

import {
  idKeyAt,
  idPlaces,
  valuePlace,
} from "../../../../src/editor/configuration/ids/places.ts";
import { parseYaml } from "../../../../src/editor/yaml/parse.ts";
import { applyEdits, type Edit } from "../../../../src/editor/yaml/spans.ts";
import { fakeDocument } from "../../../document.ts";

const id = "swept0id0new";
const corpus = new URL("../../../../../tests/corpus/", import.meta.url);
const tests = new URL("../", import.meta.url);

// The YAML in the tests of the integration, and what can be a part of a
// configuration in the ones of this extension.
function* sources(): Generator<[area: string, text: string]> {
  for (const area of ["automation", "script"])
    for (const name of readdirSync(new URL(area, corpus)))
      if (name.endsWith(".yaml")) {
        const text = readFileSync(new URL(area + "/" + name, corpus), "utf8");
        yield [area, text.slice(text.indexOf("\n---\n") + 5)];
      }

  const seen = new Set<string>();
  for (const name of readdirSync(tests, { recursive: true }) as string[]) {
    if (!name.endsWith(".test.ts") || name.endsWith("sweep.test.ts")) continue;
    const text = readFileSync(new URL(name, tests), "utf8");
    const found: string[] = [];
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
    ts.forEachChild(file, function collect(node) {
      if (ts.isStringLiteralLike(node)) found.push(node.text);
      ts.forEachChild(node, collect);
    });
    for (const literal of found) {
      const yaml = literal.replaceAll("⌖", "");
      if (!/^ *(?:- )?[\w ]+:/.test(yaml) || seen.has(yaml)) continue;
      seen.add(yaml);
      const area = ["automation", "scene", "template", "sensor", "root"];
      for (const each of area) yield [each, yaml];
    }
  }
}

// Whatever Spook decides, this only looks at the YAML from before and after.
function check(text: string, edit: Edit, area: string, at: number) {
  const after = applyEdits(text, [edit]);
  const tree = parseYaml(after);
  const label = [area, at, text, after].join("\n---\n");
  assert.ok(tree.errors.length <= parseYaml(text).errors.length, label);

  const keys: { pair: Pair; path: string[] }[] = [];
  visit(tree, {
    Pair(_, pair, path) {
      if (!isScalar(pair.value) || pair.value.value !== id) return;
      const names = path.flatMap((parent) =>
        "key" in parent && isScalar(parent.key)
          ? [String(parent.key.value)]
          : [],
      );
      keys.push({ pair, path: names });

      const map = path.at(-1);
      assert.ok(isMap(map) && map.range, label);
      // Together with the line of the cursor, it is one thing.
      const line = applyEdits(text.slice(0, at), edit.end <= at ? [edit] : []);
      const first = after.lastIndexOf("\n", map.range[0]);
      assert.ok(line.length >= first, label);
      assert.ok(line.length <= map.range[2] + 1, label);
    },
  });
  assert.equal(keys.length, 1, label);
  const [{ pair, path }] = keys;
  const name = isScalar(pair.key) && pair.key.value;
  assert.ok(["id", "unique_id", "webhook_id"].includes(String(name)), label);
  // Below these, an `id` is a name or a setting.
  if (name === "id")
    for (const parent of path)
      assert.ok(
        !/^(?:triggers?|conditions?|actions?|sequence|data|entities|use_blueprint)$/.test(
          parent,
        ),
        label,
      );

  assert.deepEqual(others(tree, name), others(parseYaml(text), name), label);
}

// Everything in a tree but an ID that is new or empty. An item with nothing
// else in it is the same as an empty one.
function others(tree: ReturnType<typeof parseYaml>, name: unknown) {
  const isLeftOut = ({ key, value }: Pair) =>
    isScalar(key) &&
    key.value === name &&
    isScalar(value) &&
    (value.value === id || !value.source);
  const found: unknown[] = [];

  visit(tree, {
    Pair(_, pair) {
      if (isLeftOut(pair)) return visit.SKIP;
    },
    Node(_, node, path) {
      const { length } = path;
      const isEmpty = isMap(node) && node.items.every(isLeftOut);
      if (isEmpty) found.push([length, ""]);
      else if (isMap(node)) found.push([length, "map", node.anchor]);
      else if (isScalar(node)) found.push([length, node.source]);
      else if (isAlias(node)) found.push([length, "*" + node.source]);
      else found.push([length, "list", node.anchor]);
    },
  });
  return found;
}

test("an ID changes nothing else, whatever line the cursor is on", () => {
  let checked = 0;

  for (const [area, source] of sources()) {
    const lines = source.split("\n");
    // The cursor behind every line, and on a new one below it.
    const texts: [text: string, at: number][] = [];
    let end = -1;
    for (const line of lines) {
      const start = end + 1;
      end = start + line.length;
      texts.push([source, end], [source, start + line.search(/\S|$/)]);
      const dash = line.search(/[^ -]|$/);
      const indents = new Set([line.search(/\S|$/), dash, dash + 2]);
      for (const indent of indents) {
        const added = "\n" + " ".repeat(indent);
        texts.push([
          source.slice(0, end) + added + source.slice(end),
          end + added.length,
        ]);
      }

      // The same line with its ID taken out.
      const [key] = /^.*?\bid["']?: ?/.exec(line) ?? [];
      if (key)
        texts.push([
          source.slice(0, start) + key + source.slice(end),
          start + key.length,
        ]);
    }

    for (const [text, at] of texts) {
      const doc = fakeDocument(text);
      const [place] = idPlaces(doc, [{ start: at, end: at }], area, () => id);
      // Only a selection can replace something.
      if (place) assert.equal(place.edit.start, place.edit.end, text);

      const edits = [place?.edit, valuePlace(doc, at, area, id)?.edit];
      const key = idKeyAt(doc, at, area);
      const typed = /\w*$/.exec(text.slice(0, at))![0];
      if (key)
        edits.push({
          start: at - typed.length,
          end: at,
          text: key + ": " + id,
        });
      for (const edit of edits) {
        if (!edit) continue;
        // A suggestion takes the place of the start of a word.
        const { start, end } = edit;
        const empty = text.slice(0, start) + text.slice(end);
        const cursor = at - (end - start);
        check(empty, { ...edit, end: start }, area, cursor);
        checked++;
      }
    }
  }
  assert.ok(checked > 1_000, String(checked));
});
