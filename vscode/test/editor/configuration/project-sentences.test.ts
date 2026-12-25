import assert from "node:assert/strict";
import test from "node:test";

import { project } from "../../../src/editor/configuration/project.ts";

const source = "custom_sentences/en/queries.yaml";
const lists = "custom_sentences/en/slots/rooms.yaml";
const rules = "custom_sentences/en/rules.yaml";

async function fixture(entries: Record<string, string | undefined>) {
  const reads: string[] = [];
  const data = await project({
    async read(path) {
      reads.push(path);
      const text = entries[path];
      if (text === undefined) throw new Error("Unreadable");
      return text;
    },
    async list(path) {
      const prefix = path ? path + "/" : "";
      const names = new Map<string, boolean>();
      for (const file of Object.keys(entries)) {
        if (!file.startsWith(prefix)) continue;
        const [name, child] = file.slice(prefix.length).split("/");
        names.set(name, !!child);
      }
      return [...names].map(([name, directory]) => ({ name, directory }));
    },
  });
  return { data, reads };
}

test("Assist indexes only safe same-language siblings on demand and shares concurrent reads", async () => {
  const { data, reads } = await fixture({
    "configuration.yaml": "script: !include custom_sentences/en/script.yaml",
    [source]: "lists:\n  windows: {wildcard: true}",
    [lists]: "language: en\r\nlists:\r\n  room: {values: [kitchen]}",
    [rules]: "expansion_rules:\n  greet: hi",
    "custom_sentences/en/script.yaml": "hello: {sequence: []}",
    "custom_sentences/en/.cache/hidden.yaml": "",
    "custom_sentences/en/slots/secrets.yaml": "",
    "custom_sentences/en/other.yml": "",
    "custom_sentences/en-GB/rules.yaml": "",
    "custom_sentences/nl/rules.yaml": "",
  });
  assert.deepEqual(reads, [
    "configuration.yaml",
    "custom_sentences/en/script.yaml",
  ]);
  reads.length = 0;
  const [first, second] = await Promise.all([
    data.sentenceFiles(source),
    data.sentenceFiles(source),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.limited, false);
  assert.deepEqual(reads, [rules, lists]);
  assert.deepEqual(
    first.files.map(({ path, declarations }) => [
      path,
      declarations.map(({ kind, name, line, column }) => [
        kind,
        name,
        line,
        column,
      ]),
    ]),
    [
      [rules, [["rule", "greet", 1, 2]]],
      [lists, [["list", "room", 2, 2]]],
    ],
  );
  assert.deepEqual(
    (await data.sentenceFiles(lists)).files.map((file) => file.path),
    [source, rules],
  );
  assert.deepEqual(reads, [rules, lists, source]);
});

test("unsafe paths and missing roots cannot trigger sibling reads", async () => {
  for (const configuration of [true, false]) {
    const { data, reads } = await fixture({
      ...(configuration ? { "configuration.yaml": "" } : {}),
      [source]: "",
      [rules]: "",
    });
    reads.length = 0;
    for (const path of [
      "custom_sentences/en/../en/queries.yaml",
      "custom_sentences/en/.hidden.yaml",
      "custom_sentences/en/secrets.yaml",
      "custom_sentences/en/unlisted.yaml",
      "configuration.yaml",
      ...(!configuration ? [source] : []),
    ])
      assert.deepEqual((await data.sentenceFiles(path)).files, []);
    assert.deepEqual(reads, []);
  }
});

test("unreadable siblings never hide valid declarations", async () => {
  const { data } = await fixture({
    "configuration.yaml": "",
    [source]: "",
    "custom_sentences/en/broken.yaml": undefined,
    [rules]: "expansion_rules: {greet: hi}",
  });
  const result = await data.sentenceFiles(source);
  assert.equal(result.limited, true);
  assert.deepEqual(
    result.files.map((file) => file.path),
    [rules],
  );
  assert.equal(data.limited, false);
});

test("excessive file counts mark only the language index incomplete", async () => {
  const { data, reads } = await fixture({
    "configuration.yaml": "",
    [source]: "",
    ...Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [
        "custom_sentences/en/slot" + i + ".yaml",
        "lists: {}",
      ]),
    ),
  });
  const result = await data.sentenceFiles(source);
  assert.equal(result.limited, true);
  assert.equal(result.files.length, 128);
  assert.equal(reads.length, 129);
  assert.equal(data.limited, false);
});
