import assert from "node:assert/strict";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { scriptFieldReferences } from "../../../src/editor/configuration/script-references.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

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

const renamed = {
  entity_id: "script.renamed",
  script_key: "welcome",
  ownership: "file",
};
const collision = {
  entity_id: "script.welcome",
  script_key: "other",
  ownership: "file",
};
const mixed = `sequence:
  - action: script.welcome
    data: {message: direct}
  - action: script.turn_on
    target: {entity_id: script.renamed}
    data: {variables: {'message': launched}}
  - action: script.turn_on
    target: {entity_id: script.welcome}
    data: {variables: {message: other}}
  - action: script.renamed
    data: {message: unrelated}`;
const legacy = `sequence:
  - service: script.turn_on
    data:
      entity_id: script.renamed
      variables:
        message: legacy`;
const mixedPath = "scripts/mixed.yaml";
const legacyPath = "scripts/legacy.yaml";
const linked = {
  [path]: welcome,
  [other]: welcome,
  [mixedPath]: mixed,
  [legacyPath]: legacy,
};
const identities = async () => scriptIdentities([renamed, collision]);

test("renamed launches and direct callers share exact locations once, including legacy data targets", async () => {
  const { data } = await fixture(root, linked);
  for (const [file, text, offset] of [
    [mixedPath, mixed, mixed.indexOf("'message'") + 2],
    [legacyPath, legacy, legacy.indexOf("message")],
    [configuration, root, root.indexOf("message")],
    [path, welcome, welcome.indexOf("message")],
  ] as const) {
    const refs = await scriptFieldReferences(
      data,
      file,
      text,
      offset,
      true,
      () => true,
      identities,
    );
    const expected = [
      [configuration, 6, 12, 19],
      [mixedPath, 3, 12, 19],
      [mixedPath, 6, 25, 32],
      [legacyPath, 6, 9, 16],
    ];
    if (file !== path) expected.push([path, 2, 3, 10], [path, 5, 15, 22]);
    assert.deepEqual(
      refs?.map((r) => [r.path, r.start.line, r.start.col, r.end.col]).sort(),
      expected.sort(),
      file,
    );
  }
});

test("a launch entity sharing a direct action name belongs only to its registered script", async () => {
  const { data } = await fixture(root, linked);
  const refs = await scriptFieldReferences(
    data,
    mixedPath,
    mixed,
    mixed.indexOf("message: other"),
    true,
    () => true,
    identities,
  );
  assert.deepEqual(
    refs?.map((r) => [r.path, r.start.line]),
    [
      [other, 2],
      [other, 5],
      [mixedPath, 9],
    ],
  );
});

test("missing and ambiguous identities suppress launches but retain direct calls", async () => {
  const { data } = await fixture(root, linked);
  for (const rows of [
    undefined,
    [renamed, { ...renamed, entity_id: "script.another" }],
    [renamed, { ...renamed, script_key: "other" }],
  ]) {
    const lookup = async () => rows && scriptIdentities(rows);
    assert.equal(
      await scriptFieldReferences(
        data,
        legacyPath,
        legacy,
        legacy.indexOf("message"),
        true,
        () => true,
        lookup,
      ),
      undefined,
    );
    const refs = await scriptFieldReferences(
      data,
      path,
      welcome,
      welcome.indexOf("message"),
      false,
      () => true,
      lookup,
    );
    assert.deepEqual(
      refs?.map((r) => [r.path, r.start.line]),
      [
        [configuration, 6],
        [mixedPath, 3],
      ],
    );
  }
});

test("discard references if the connection changes during identity lookup", async () => {
  const { data } = await fixture(root, linked);
  let current = true;
  const refs = await scriptFieldReferences(
    data,
    legacyPath,
    legacy,
    legacy.indexOf("message"),
    true,
    () => current,
    async () => {
      current = false;
      return identities();
    },
  );
  assert.equal(current, false);
  assert.equal(refs, undefined);
});

test("dynamic or multi-script targets cannot bind variables to one script", async () => {
  for (const target of ['"{{ target }}"', "[script.renamed, script.welcome]"]) {
    const text = legacy.replace("script.renamed", target);
    const { data } = await fixture(root, { ...linked, [legacyPath]: text });
    assert.equal(
      await scriptFieldReferences(
        data,
        legacyPath,
        text,
        text.indexOf("message"),
        true,
        () => true,
        identities,
      ),
      undefined,
    );
    const refs = await scriptFieldReferences(
      data,
      path,
      welcome,
      welcome.indexOf("message"),
      false,
      () => true,
      identities,
    );
    assert.equal(
      refs?.some((r) => r.path === legacyPath),
      false,
    );
  }
});

test("script callers overlap four reads, preserve order and stop on cancellation", async () => {
  const callers = Array.from(
    { length: 10 },
    (_, i) => `scripts/call_${i}.yaml`,
  );
  const { data } = await fixture("script: !include_dir_named scripts", {
    [path]: welcome,
    ...Object.fromEntries(callers.map((file) => [file, files[other]])),
  });
  const read = data.readSource;
  let active = 0;
  let peak = 0;
  let count = 0;
  let current = true;
  let cancel = false;
  data.readSource = async (file) => {
    count++;
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    if (cancel) current = false;
    if (file === callers[2]) throw Error("unavailable");
    return read(file);
  };
  const lookup = () =>
    scriptFieldReferences(
      data,
      path,
      welcome,
      welcome.indexOf("message"),
      false,
      () => current,
    );
  assert.deepEqual(
    (await lookup())?.map((hit) => hit.path),
    callers.filter((file) => file !== callers[2]),
  );
  assert.equal(peak, 4);
  count = 0;
  cancel = true;
  assert.equal(await lookup(), undefined);
  assert.equal(count, 4);
});
