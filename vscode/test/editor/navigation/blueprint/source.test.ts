import assert from "node:assert/strict";
import test from "node:test";

import { blueprintSource } from "../../../../src/editor/navigation/blueprint/source.ts";

const text = "# 👻\nuse_blueprint:\n  path: 'author/example.yaml' # source";
const load = async (folder: string) => ({
  current: () => folder !== "stale",
  data: {
    async isBlueprint(path: string) {
      if (folder === "offline") throw new Error();
      return (
        folder !== "missing" && path === "blueprints/script/author/example.yaml"
      );
    },
  },
});

test("a managed script links the exact path in a unique linked folder", async () => {
  const match = await blueprintSource(
    "script",
    text,
    ["missing", "home"],
    load,
  );
  assert.ok(match);
  assert.equal(match.folder, "home");
  assert.equal(match.path, "blueprints/script/author/example.yaml");
  assert.equal(text.slice(match.start, match.end), "'author/example.yaml'");
  assert.equal(
    await blueprintSource("automation", text, ["home"], load),
    undefined,
  );
});

test("ambiguous, unavailable and invalidated checkouts suppress links", async () => {
  for (const folders of [
    [],
    ["missing"],
    ["home", "copy"],
    ["home", "offline"],
    ["stale"],
  ]) {
    assert.equal(
      await blueprintSource("script", text, folders, load),
      undefined,
    );
  }
});

test("unsafe paths and unrelated YAML never trigger project reads", async () => {
  let reads = 0;
  const inspect = async () => {
    reads++;
    return undefined;
  };
  await blueprintSource("dashboard", text, ["home"], inspect);
  for (const source of [
    "data: {use_blueprint: {path: example.yaml}}",
    "use_blueprint: [",
    ...[
      "../other.yaml",
      "/root.yaml",
      "a/secrets.yaml",
      "!secret example.yaml",
      "https://example.org/a.yaml",
    ].map((path) => "use_blueprint:\n  path: " + path),
  ]) {
    await blueprintSource("automation", source, ["home"], inspect);
  }
  assert.equal(reads, 0);
});
