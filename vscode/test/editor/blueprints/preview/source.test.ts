import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  homeBlueprint,
  readDefinition,
} from "../../../../src/editor/blueprints/preview/source.ts";
import type { CompletionSource } from "../../../../src/editor/completion/source.ts";

const source: CompletionSource = {
  kind: "automation",
  start: 0,
  text: "",
  current: () => true,
};
const path = "author/lights.yaml";

test("a linked instance only reads from its own project and domain", async () => {
  const files: string[] = [];
  const linked = {
    ...source,
    async readBlueprint(file: string) {
      files.push(file);
      return "local";
    },
  };
  assert.equal(await readDefinition(linked, path), "local");
  for (const invalid of [
    "../script/lights.yaml",
    "/lights.yaml",
    "author//lights.yaml",
    "author/secrets.yaml",
    "file:lights.yaml",
    "lights.json",
  ])
    assert.equal(await readDefinition(linked, invalid), undefined);
  assert.equal(
    await readDefinition({ ...linked, kind: "dashboard" }, path),
    undefined,
  );
  assert.equal(await readDefinition(source, path), undefined);
  assert.deepEqual(files, ["blueprints/automation/author/lights.yaml"]);
});

test("stale instances skip reads and discard in-flight results", async () => {
  let current = false;
  let calls = 0;
  const linked = {
    ...source,
    current: () => current,
    async readBlueprint() {
      calls++;
      current = false;
      return "old";
    },
  };
  assert.equal(await readDefinition(linked, path), undefined);
  assert.equal(calls, 0);
  current = true;
  assert.equal(await readDefinition(linked, path), undefined);
  assert.equal(calls, 1);
});

test("managed drafts use the exact file on the home, and nothing when it does not give it", async () => {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities: ["editor.folder"] },
      async request(...args: unknown[]) {
        calls.push(args);
        if (calls.length > 1) return { refused: "closed", why: "outside" };
        const text = "on the home";
        const data = Buffer.from(text).toString("base64");
        return { marker: "one", size: text.length, data };
      },
    },
  } as unknown as Remote;
  const draft: CompletionSource = {
    ...source,
    kind: "script",
    readBlueprint: homeBlueprint(remote),
  };
  assert.equal(await readDefinition(draft, path), "on the home");
  assert.equal(await readDefinition(draft, path), undefined);
  const request = [
    "spook/editor/folder_read",
    { path: "blueprints/script/author/lights.yaml" },
  ];
  assert.deepEqual(calls, [request, request]);
});
