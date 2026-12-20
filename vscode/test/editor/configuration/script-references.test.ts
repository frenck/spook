import assert from "node:assert/strict";
import test from "node:test";
import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { scriptFieldReferences } from "../../../src/editor/configuration/script-references.ts";
const caller = `automation:
  - alias: 🌙
    actions:
      - action: script.welcome
        data:
          "message": hello`.replaceAll("\n", "\r\n");
async function fixture(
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
  return { data, source, text: all[source] };
}

const root = caller + "\nscript: !include_dir_named scripts";
const welcome = `fields:
  message:
    name: Text
sequence:
  - stop: "{{ message }}"`;
const path = "scripts/welcome.yaml";
const other = "scripts/other.yaml";
const files = {
  [path]: welcome,
  [other]: `sequence:
  - action: script.welcome
    data: {message: "ok"}
  - action: script.turn_on
    target: {entity_id: script.welcome}
    data: {variables: {message: "skip"}}
  - action: script.unrelated
    data: {message: "skip"}`,
};

test("a caller finds the declaration, scoped template reads and direct calls only", async () => {
  const { data, source, text } = await fixture(root, files);
  const refs = await scriptFieldReferences(
    data,
    source,
    text,
    text.indexOf("message"),
    true,
    () => true,
  );
  assert.deepEqual(
    refs?.map((r) => [r.path, r.start.line, r.start.col, r.end.col]),
    [
      [path, 2, 3, 10],
      [path, 5, 15, 22],
      [configuration, 6, 12, 19],
      [other, 3, 12, 19],
    ],
  );
  assert.deepEqual(
    await scriptFieldReferences(
      data,
      source,
      text,
      text.indexOf("message"),
      false,
      () => true,
    ),
    refs?.slice(1),
  );
});

test("from a declaration or template only caller keys are added to variable references", async () => {
  for (const link of [
    "script: !include_dir_named scripts",
    "script:\n  welcome: !include scripts/welcome.yaml",
  ]) {
    const { data } = await fixture(caller + "\n" + link, { [path]: welcome });
    for (const offset of [
      welcome.indexOf("message"),
      welcome.lastIndexOf("message"),
    ]) {
      const refs = await scriptFieldReferences(
        data,
        path,
        welcome,
        offset,
        true,
        () => true,
      );
      assert.deepEqual(
        refs?.map((r) => r.path),
        [configuration],
        link,
      );
    }
  }
});

test("resolve two scripts in one package independently", async () => {
  const pkg =
    caller +
    "\nscript:\n  welcome:\n    fields: {message: {}}\n    sequence: []\n  other:\n    fields: {message: {}}\n    sequence: []";
  const file = "packages/test.yaml";
  const { data } = await fixture(
    "homeassistant:\n  packages: !include_dir_named packages",
    { [file]: pkg },
  );
  const found = await scriptFieldReferences(
    data,
    file,
    pkg,
    pkg.indexOf("message: {}"),
    false,
    () => true,
  );
  assert.deepEqual(
    found?.map((r) => r.start.line),
    [6],
  );
  assert.deepEqual(
    await scriptFieldReferences(
      data,
      file,
      pkg,
      pkg.lastIndexOf("message"),
      false,
      () => true,
    ),
    [],
  );
});

test("ambiguous definitions and cancelled reads yield no references", async () => {
  const { data } = await fixture(
    root + "\nscript extra:\n  welcome:\n    sequence: []",
    files,
  );
  assert.equal(
    await scriptFieldReferences(
      data,
      path,
      welcome,
      welcome.indexOf("message"),
      true,
      () => true,
    ),
    undefined,
  );
  const project = (await fixture(root, files)).data;
  let active = true;
  const read = project.readSource;
  project.readSource = async (file) => {
    active = false;
    return read(file);
  };
  assert.equal(
    await scriptFieldReferences(
      project,
      path,
      welcome,
      welcome.indexOf("message"),
      true,
      () => active,
    ),
    undefined,
  );
  assert.equal(active, false);
});
