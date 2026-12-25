import assert from "node:assert/strict";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import {
  localScriptFields,
  scriptFieldDefinition,
} from "../../../src/editor/configuration/script-field.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

const caller = `automation:
  - alias: 🌙
    actions:
      - action: script.welcome
        data:
          "message": hello`.replaceAll("\n", "\r\n");
const body = "# Header\r\nfields:\r\n  'message': {name: Text}\r\nsequence: []";
const dictionary = "welcome:\n  fields:\n    'message': {}\n  sequence: []";

async function fixture(
  root: string,
  files: Record<string, string> = {},
  source = configuration,
) {
  const all: Record<string, string> = files;
  all[configuration] = root;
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
  return { data, source, text: all[source] };
}

async function find(...args: Parameters<typeof fixture>) {
  const { data, source, text } = await fixture(...args);
  return scriptFieldDefinition(data, source, text, text.indexOf("message") + 2);
}

async function fields(...args: Parameters<typeof fixture>) {
  const { data, source, text } = await fixture(...args);
  return localScriptFields(data, source, text)("script.welcome");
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

test("read only safe script input metadata from named and individual includes", async () => {
  for (const link of [
    "script: !include_dir_named scripts",
    "script:\n  welcome: !include scripts/welcome.yaml",
  ]) {
    assert.deepEqual(
      await fields(caller + "\n" + link, { "scripts/welcome.yaml": body }),
      { message: { name: "Text", required: false } },
      link,
    );
  }
  assert.deepEqual(
    await fields(caller + "\nscript: !include scripts.yaml", {
      "scripts.yaml": dictionary,
    }),
    { message: { required: false } },
  );
});

test("use the current package text for the matching script and omit private values", async () => {
  const path = "packages/room.yaml";
  const pkg =
    caller +
    `
script:
  other:
    sequence: []
  welcome:
    fields:
      message:
        name: Saved
        required: true
        default: private
        selector: {select: {options: [Home, Away]}}
    sequence: []`;
  const { data } = await fixture(
    "homeassistant:\n  packages: !include_dir_named packages",
    { [path]: pkg },
    path,
  );
  assert.deepEqual(
    await localScriptFields(
      data,
      path,
      pkg.replace("Saved", "Draft"),
    )("script.welcome"),
    {
      message: {
        name: "Draft",
        required: true,
        selector: { select: { options: ["Home", "Away"] } },
      },
    },
  );
});

test("reject indirect, ambiguous and unsafe local script metadata", async () => {
  const root = caller + "\nscript: !include scripts.yaml";
  const files = { "scripts.yaml": dictionary };
  for (const extra of [
    "script extra: !include scripts.yaml",
    "script extra:\n  welcome:\n    sequence: []",
  ]) {
    assert.equal(await fields(root + "\n" + extra, files), undefined);
  }
  for (const name of ["!secret label", "'{{ name }}'"]) {
    assert.equal(
      await fields(root, {
        "scripts.yaml": dictionary.replace("{}", "{name: " + name + "}"),
      }),
      undefined,
    );
  }
  const { data, source, text } = await fixture(root, {
    "scripts.yaml": dictionary.replace("welcome", "turn_on"),
  });
  assert.equal(
    await localScriptFields(data, source, text)("script.turn_on"),
    undefined,
  );
});

test("a file with many scripts is read once for all calls of one check", async () => {
  const names = Array.from({ length: 20 }, (_, index) => "room_" + index);
  const files: Record<string, string> = {
    "scripts.yaml": names
      .map((name) => dictionary.replace("welcome", name))
      .join("\n"),
    "alone.yaml": "fields: {message: {}}\nsequence: []",
  };
  const { data, source, text } = await fixture(
    `script: !include scripts.yaml\nscript more:\n  alone: !include alone.yaml`,
    files,
  );
  const reads: string[] = [];
  const counted = {
    ...data,
    readSource(path: string) {
      reads.push(path);
      return data.readSource(path);
    },
  };

  const read = localScriptFields(counted, source, text);
  for (const name of [...names, "alone", ...names])
    assert.deepEqual(
      await read("script." + name),
      { message: { required: false } },
      name,
    );
  assert.deepEqual(reads, ["scripts.yaml", "alone.yaml"]);

  // The next check reads what is there by then.
  files["scripts.yaml"] = files["scripts.yaml"].replaceAll(
    "message",
    "changed",
  );
  const next = localScriptFields(counted, source, text);
  assert.deepEqual(await next("script.room_3"), {
    changed: { required: false },
  });
});

const launch = caller
  .replace(
    "action: script.welcome",
    "action: script.turn_on\n        target: {entity_id: script.arrival}",
  )
  .replace('"message": hello', 'variables: {"message": hello}');
const renamed = {
  entity_id: "script.arrival",
  script_key: "welcome",
  ownership: "file",
};

test("launch inputs resolve the verified script key even when the renamed ID matches a different file", async () => {
  const { data, source, text } = await fixture(
    launch + "\nscript: !include_dir_named scripts",
    {
      "scripts/welcome.yaml": body,
      "scripts/arrival.yaml": body,
    },
  );
  const offset = text.indexOf("message") + 2;
  for (const scripts of [
    async () => undefined,
    async () => {
      throw Error("offline");
    },
    async () => scriptIdentities([]),
    async () =>
      scriptIdentities([renamed, { ...renamed, entity_id: "script.second" }]),
    async () =>
      scriptIdentities([renamed, { ...renamed, script_key: "arrival" }]),
  ]) {
    assert.equal(
      await scriptFieldDefinition(data, source, text, offset, scripts),
      undefined,
    );
  }
  assert.deepEqual(
    await scriptFieldDefinition(data, source, text, offset, async () =>
      scriptIdentities([renamed]),
    ),
    {
      path: "scripts/welcome.yaml",
      start: { line: 3, col: 4 },
      end: { line: 3, col: 11 },
    },
  );
});

test("only consult script identities for a launch input key", async () => {
  let reads = 0;
  const scripts = async () => {
    reads++;
    return scriptIdentities([renamed]);
  };
  const { data, source, text } = await fixture(
    launch +
      "\n" +
      caller.slice(caller.indexOf("  - alias:")) +
      "\nscript: !include scripts.yaml",
    { "scripts.yaml": dictionary },
  );
  for (const word of [
    "script.turn_on",
    "script.arrival",
    "variables",
    "hello",
  ]) {
    assert.equal(
      await scriptFieldDefinition(
        data,
        source,
        text,
        text.indexOf(word) + 1,
        scripts,
      ),
      undefined,
    );
  }
  const direct = await scriptFieldDefinition(
    data,
    source,
    text,
    text.lastIndexOf("message") + 1,
    scripts,
  );
  assert.equal(direct?.path, "scripts.yaml");
  assert.equal(reads, 0);
});
