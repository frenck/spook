import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  listShared,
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
  await assert.rejects(listShared(remote), /Update Spook/);
  await assert.rejects(readShared(remote, path), /Update Spook/);
  assert.deepEqual(calls, []);
  const valid = fixture({});
  await assert.rejects(
    readShared(valid.remote, "themes/../private.yaml"),
    /unavailable/,
  );
  assert.deepEqual(valid.calls, []);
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
