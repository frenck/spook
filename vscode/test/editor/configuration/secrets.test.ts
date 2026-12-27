import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";

import {
  secretCatalog,
  secretKeys,
} from "../../../src/editor/configuration/secrets.ts";

test("keep only top-level key names and their exact source ranges", () => {
  const text = `# comment
logger: debug
"wifi_name": private-value
'door''s code': |-
  private-line: hidden
service:
  nested: private-field
`;
  const keys = secretKeys(text);
  assert.ok(keys);
  assert.deepEqual(
    [...keys].map(([key, { start, end }]) => [key, text.slice(start, end)]),
    [
      ["wifi_name", '"wifi_name"'],
      ["door's code", "'door''s code'"],
      ["service", "service"],
    ],
  );
  assert.doesNotMatch(JSON.stringify([...keys]), /private|hidden|nested/);
});

test("empty secret files have no keys", () => {
  assert.deepEqual(secretKeys(""), new Map());
  assert.deepEqual(secretKeys("# no credentials yet\n"), new Map());
});

test("discard the entire index for broken, ambiguous or complex keys", () => {
  for (const text of [
    "key: [unfinished",
    "- first\n- second",
    "scalar",
    "key: first\n'key': second",
    "? [a, b]\n: value",
  ]) {
    assert.equal(secretKeys(text), undefined);
  }
});

test("resolve each key from the nearest directory up to the configuration root", async () => {
  const reads: string[] = [];
  const files = new Map([
    ["packages/hall/secrets.yaml", "token: private-local"],
    ["secrets.yaml", "token: private-root\nhost: private-host"],
  ]);
  const result = await secretCatalog(
    "packages/hall/lights.yaml",
    async (path) => {
      reads.push(path);
      return files.get(path);
    },
  );
  assert.deepEqual(reads, [
    "packages/hall/secrets.yaml",
    "packages/secrets.yaml",
    "secrets.yaml",
  ]);
  assert.equal(result.incomplete, false);
  assert.equal(result.keys.size, 2);
  assert.equal(result.keys.get("token")?.path, "packages/hall/secrets.yaml");
  assert.equal(result.keys.get("host")?.path, "secrets.yaml");
  assert.doesNotMatch(JSON.stringify([...result.keys]), /private/);
});

test("secret values stay out of results, read paths and inspected output", async () => {
  const sentinel = "sentinel-secret-value";
  const exposed = (value: unknown) =>
    inspect(value, { depth: null, showHidden: true });
  const reads: string[] = [];
  const files = new Map([
    ["packages/hall/secrets.yaml", `token: ${sentinel}\n`],
    ["secrets.yaml", `host: ${sentinel}\n`],
  ]);
  const result = await secretCatalog(
    "packages/hall/lights.yaml",
    async (path) => {
      reads.push(path);
      return files.get(path);
    },
  );
  assert.equal(result.incomplete, false);
  assert.deepEqual(
    [...result.keys].map(([name, { path, ...range }]) => [
      name,
      path,
      Object.keys(range),
    ]),
    [
      ["token", "packages/hall/secrets.yaml", ["start", "end"]],
      ["host", "secrets.yaml", ["start", "end"]],
    ],
  );
  assert.doesNotMatch(exposed(result), new RegExp(sentinel));
  assert.doesNotMatch(JSON.stringify([...result.keys]), new RegExp(sentinel));
  assert.doesNotMatch(reads.join("\n"), new RegExp(sentinel));

  const failures = [
    async () => `token: [${sentinel}`,
    async () => {
      throw new Error(sentinel);
    },
  ];
  for (const readFailure of failures) {
    const broken = await secretCatalog(
      "packages/hall/lights.yaml",
      async (path) =>
        path === "packages/hall/secrets.yaml"
          ? readFailure()
          : `host: ${sentinel}\n`,
    );
    assert.equal(broken.incomplete, true);
    assert.doesNotMatch(exposed(broken), new RegExp(sentinel));
  }
});

test("a missing secrets file leaves lookup complete", async () => {
  const result = await secretCatalog(
    "configuration.yaml",
    async () => undefined,
  );
  assert.equal(result.incomplete, false);
  assert.equal(result.keys.size, 0);
});

test("stop before a shadowed ancestor when a nearer file fails", async () => {
  for (const failure of ["invalid", "unreadable"]) {
    const reads: string[] = [];
    const result = await secretCatalog(
      "packages/room/light.yaml",
      async (path) => {
        reads.push(path);
        if (path === "packages/room/secrets.yaml")
          return "local: private-value";
        if (path === "secrets.yaml") return "token: private-root";
        if (failure === "invalid") return "token: [private-invalid";
        throw new Error("private-provider-error");
      },
    );
    assert.deepEqual(reads, [
      "packages/room/secrets.yaml",
      "packages/secrets.yaml",
    ]);
    assert.equal(result.incomplete, true);
    assert.deepEqual([...result.keys.keys()], ["local"]);
    assert.doesNotMatch(JSON.stringify([result, ...result.keys]), /private/);
  }
});

test("do not suggest multiline, tagged, merge or control-character keys", () => {
  for (const text of [
    "? |\n  token\n: value",
    "!custom key: value",
    "<<: {name: value}",
    '"bad\\nkey": value',
  ]) {
    assert.equal(secretKeys(text), undefined);
  }
});
