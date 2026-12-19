import assert from "node:assert/strict";
import test from "node:test";
import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { scriptFieldDefinition } from "../../../src/editor/configuration/script-field.ts";

const caller = `automation:
  - alias: 🌙
    actions:
      - action: script.welcome
        data:
          "message": hello`.replaceAll("\n", "\r\n");
const body = "# Header\r\nfields:\r\n  'message': {name: Text}\r\nsequence: []";
const dictionary = "welcome:\n  fields:\n    'message': {}\n  sequence: []";

async function find(
  root: string,
  files: Record<string, string> = {},
  source = configuration,
) {
  const all: Record<string, string> = { [configuration]: root, ...files };
  const data = await project({
    async read(path) {
      return all[path];
    },
    async list(path) {
      const prefix = path ? path + "/" : "";
      const entries = new Map<string, boolean>();
      for (const key of Object.keys(all)) {
        if (!key.startsWith(prefix)) continue;
        const [name, child] = key.slice(prefix.length).split("/");
        entries.set(name, !!child);
      }
      return [...entries].map(([name, directory]) => ({ name, directory }));
    },
  });
  return scriptFieldDefinition(
    data,
    source,
    all[source],
    all[source].indexOf("message") + 2,
  );
}

test("jump from a direct field to its declaration in a script dictionary or named directory", async () => {
  assert.deepEqual(
    await find(caller + "\nscript: !include scripts.yaml", {
      "scripts.yaml": dictionary,
    }),
    {
      path: "scripts.yaml",
      start: { line: 3, col: 6 },
      end: { line: 3, col: 13 },
    },
  );
  for (const link of [
    "script: !include_dir_named scripts",
    "script:\n  welcome: !include scripts/welcome.yaml",
  ]) {
    assert.deepEqual(
      await find(caller + "\n" + link, { "scripts/welcome.yaml": body }),
      {
        path: "scripts/welcome.yaml",
        start: { line: 3, col: 4 },
        end: { line: 3, col: 11 },
      },
      link,
    );
  }
});

test("resolve calls within one package and select only the matching script body", async () => {
  const pkg =
    caller +
    "\nscript:\n  other:\n    fields: {message: {}}\n    sequence: []\n  welcome:\n    fields: {message: {}}\n    sequence: []";
  const path = "packages/room.yaml";
  assert.deepEqual(
    await find(
      "homeassistant:\n  packages: !include_dir_named packages",
      { [path]: pkg },
      path,
    ),
    { path, start: { line: 12, col: 14 }, end: { line: 12, col: 21 } },
  );
});

test("skip indirect calls, missing fields, multiple definitions and shared includes", async () => {
  const files = { "scripts.yaml": dictionary };
  const include = "\nscript: !include scripts.yaml";
  const indirect = caller
    .replace(
      "action: script.welcome",
      "action: script.turn_on\n        target: {entity_id: script.welcome}",
    )
    .replace('"message": hello', "variables: {message: hello}");
  assert.equal(await find(indirect + include, files), undefined);
  assert.equal(
    await find(caller + include, {
      "scripts.yaml": dictionary.replace("message", "other"),
    }),
    undefined,
  );
  for (const extra of [
    "script extra: !include scripts.yaml",
    "script extra:\n  welcome:\n    fields: {message: {}}\n    sequence: []",
    "automation extra: !include scripts.yaml",
  ]) {
    assert.equal(await find(caller + include + "\n" + extra, files), undefined);
  }
});
