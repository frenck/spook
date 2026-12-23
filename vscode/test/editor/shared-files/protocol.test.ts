import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  changeDirectory,
  listShared,
  moveConfiguration,
  saveConfiguration,
  readShared,
} from "../../../src/editor/shared-files/protocol.ts";

const path = "themes/coffee.yaml";
function fixture(result: unknown, enabled = true) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities: enabled ? ["editor.shared_yaml"] : [] },
      async request(...args: unknown[]) {
        calls.push(args);
        if (result instanceof Error) throw result;
        return result;
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

test("unavailable sharing, no files and an explicit file grant stay distinct", async () => {
  for (const files of [null, [], [path]]) {
    const { remote, calls } = fixture({ files });
    assert.deepEqual(await listShared(remote), files);
    assert.deepEqual(calls, [["spook/editor/shared_yaml", {}]]);
  }
  const text = "# color\r\nCoffee:\r\n  primary-color: '#abcdef'\r\n";
  const { remote, calls } = fixture({ text });
  assert.equal(await readShared(remote, path), text);
  assert.deepEqual(calls, [["spook/editor/shared_yaml", { path }]]);
});

test("paths and capabilities are checked before any request", async () => {
  const { remote, calls } = fixture({}, false);
  await assert.rejects(listShared(remote), /newer Spook/);
  await assert.rejects(readShared(remote, path), /newer Spook/);
  assert.deepEqual(calls, []);
  const valid = fixture({});
  await assert.rejects(
    readShared(valid.remote, "themes/../private.yaml"),
    /unavailable/,
  );
  assert.deepEqual(valid.calls, []);
});

test("legacy sharing cannot authorize configuration mutations", async () => {
  const revision = "a".repeat(64);
  const { remote, calls } = fixture({ revision });
  await assert.rejects(
    saveConfiguration(remote, path, revision, new TextEncoder().encode("a: b")),
    /newer Spook/,
  );
  await assert.rejects(
    moveConfiguration(remote, path, revision),
    /newer Spook/,
  );
  await assert.rejects(changeDirectory(remote, "packages/new"), /newer Spook/);
  assert.deepEqual(calls, []);
});

test("reject duplicate write and directory grants", async () => {
  const files = [path, "configuration.yaml"];
  for (const grant of [
    { writable: [path, path] },
    { managed_directories: ["packages", "packages"] },
  ]) {
    const { remote } = fixture({ files, ...grant });
    remote.client.result.capabilities.push("editor.configuration_files");
    await assert.rejects(listShared(remote, true), /invalid list/);
  }
});

test("invalid responses never disclose partial paths or file contents", async () => {
  for (const files of [
    [path, path],
    [path, "secrets.yaml"],
    {},
    [null],
    Array.from({ length: 129 }, (_, i) => "themes/" + i + ".yaml"),
  ])
    await assert.rejects(listShared(fixture({ files }).remote), /invalid list/);
  for (const value of [
    null,
    { text: 0 },
    { text: "a\0b" },
    { text: "é".repeat(262145) },
    new Error("private info"),
  ]) {
    await assert.rejects(
      readShared(fixture(value).remote, path),
      (e) =>
        e instanceof Error &&
        !e.message.includes("private info") &&
        e.message.includes("unavailable"),
    );
  }
});

test("remote saves screen common literal credentials before sending YAML", async () => {
  const { remote, calls } = fixture({ revision: "a".repeat(64) });
  remote.client.result.capabilities.push("editor.configuration_files");
  const save = (value: string) =>
    saveConfiguration(
      remote,
      path,
      "b".repeat(64),
      new TextEncoder().encode(value),
    );
  for (const value of [
    "password:   private",
    "http:\n  api_key: 'private'",
    "# access_token: private",
    "url: http://user:pass@example.org",
    "-----BEGIN RSA PRIVATE KEY-----",
  ])
    await assert.rejects(save(value), /Nothing was sent/);
  assert.equal(calls.length, 0);
  await save("password: !secret example");
  assert.equal(calls.length, 1);
});

test("template files belong only to the mounted workspace and require an existing revision", async () => {
  const template = "custom_templates/rooms/lights.jinja";
  const revision = "a".repeat(64);
  const text = "{% macro dim() %}{{ 5 }}{% endmacro %}";
  const { remote, calls } = fixture({
    text,
    revision,
    files: [template],
    writable: [template],
  });
  remote.client.result.capabilities.push("editor.configuration_files");
  assert.deepEqual(await listShared(remote, true), [template]);
  assert.equal(await readShared(remote, template, true), text);
  const bytes = new TextEncoder().encode(text);
  assert.equal(
    await saveConfiguration(remote, template, revision, bytes),
    revision,
  );
  await assert.rejects(readShared(remote, template), /unavailable/);
  await assert.rejects(
    saveConfiguration(remote, template, undefined, bytes),
    /unavailable/,
  );
  await assert.rejects(
    saveConfiguration(
      remote,
      template,
      revision,
      new TextEncoder().encode("{% set password = 'hidden' %}"),
    ),
    /credential/,
  );
  assert.equal(calls.length, 3);
});
